/**
 * The projects Home drawn (decision 22027855): its sections in the mockup's
 * order, each state said apart (no project, a failed read beside sections
 * that still draw), the reads it makes (ONE count for the row, none per
 * card), and where pod administration went (off Home, onto the Pod page).
 *
 * Every read is the page's own `trpc.<router>.<procedure>.useQuery`, answered
 * here by path, and every call is recorded: the test sees what was asked.
 *
 * Not covered: typing in the pill (the server render has no events; its rows
 * and keys are `projects-home-model.test.ts`'s), and the look (dogfood).
 */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogProblems } from "@synap-core/types/i18n";

import { routeAccess, type ConsoleRole } from "../../../lib/route-policy";
import { ConsoleRoleProvider } from "../../(admin)/components/side-nav-role";
import { en as barEn } from "../command-bar/copy";
import { en as homeEn, fr as homeFr } from "../../(admin)/home/_lib/copy";
import { en, fr } from "./copy";
import { PROJECT_COUNT_WINDOW, PROJECT_ROW_CAP } from "./projects-home-model";

interface Read {
  data?: unknown;
  isError?: boolean;
  isFetchedAfterMount?: boolean;
}
const pod = vi.hoisted(() => ({
  reads: {} as Record<
    string,
    { data?: unknown; isError?: boolean; isFetchedAfterMount?: boolean }
  >,
  calls: [] as Array<{ path: string; input: unknown; options: unknown }>,
  /** What the transcription door and the browser allow (`useVoiceDoor`). */
  voiceShown: false,
}));

// The door's own read (`GET /api/media/transcribe`) needs a browser and a
// pod; its rule (`micShown`) is `attach-voice-model.test.ts`'s.
vi.mock("../command-bar/voice-door", () => ({
  useVoiceDoor: () => ({ shown: pod.voiceShown }),
}));

vi.mock("../../../lib/trpc", () => {
  const node = (path: string[]): unknown =>
    new Proxy(
      {},
      {
        get(_target, prop) {
          if (typeof prop !== "string") return undefined;
          if (prop === "useQuery") {
            return (input: unknown, options: unknown) => {
              const key = path.join(".");
              pod.calls.push({ path: key, input, options });
              const read = pod.reads[key] ?? {};
              return {
                data: read.data,
                isError: read.isError ?? false,
                isLoading: read.data === undefined && !read.isError,
                isFetching: false,
                isFetchedAfterMount: read.isFetchedAfterMount ?? false,
                error: null,
                refetch: () => undefined,
              };
            };
          }
          if (prop === "useMutation") {
            return () => ({ mutate: () => undefined, isPending: false });
          }
          return node([...path, prop]);
        },
      }
    );
  return { trpc: node([]) };
});

vi.mock("../../../lib/i18n/locale-provider", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const i18n = await import("@synap-core/types/i18n");
  return {
    ...actual,
    useConsoleLocale: () => "en",
    useT: (catalogs: Parameters<typeof i18n.createT>[1]) =>
      i18n.createT("en", catalogs),
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push() {}, replace() {}, refresh() {} }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/home",
}));

// The Status and Safety hubs and the moved blocks read the pod on their own: here
// each only says that it was drawn, and where.
vi.mock("../../(admin)/components/section-hub", () => ({
  SectionHub: ({
    id,
    before,
    after,
  }: {
    id: string;
    before?: ReactNode;
    after?: ReactNode;
  }) => (
    <main data-hub={id}>
      <div data-slot="before">{before}</div>
      <div data-slot="after">{after}</div>
    </main>
  ),
}));
vi.mock("../../(admin)/components/recovery-codes-nudge", () => ({
  SecurityNudge: () => <i data-moved="security-nudge" />,
}));
vi.mock("../../(admin)/home/_lib/health-band", () => ({
  NeedsYouBand: ({ isAdmin }: { isAdmin: boolean }) => (
    <i data-moved="health-band" data-admin={String(isAdmin)} />
  ),
  GlanceCard: () => <i data-moved="glance" />,
}));
vi.mock("../../(admin)/home/_lib/morning-brief", () => ({
  MorningBriefCard: ({ omitEmpty }: { omitEmpty?: boolean }) => (
    <i data-moved="morning-brief" data-omit={String(Boolean(omitEmpty))} />
  ),
}));

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function project(n: number, over: Record<string, unknown> = {}) {
  return {
    id: uuid(n),
    name: `Project ${n}`,
    description: null,
    status: "active",
    phase: null,
    colorSlot: null,
    icon: null,
    sample: false,
    targetDate: null,
    mainGoal: null,
    openGoalCount: 0,
    goalCount: 0,
    usedWorkspaces: [],
    ...over,
  };
}

function signal(n: number) {
  return {
    id: `sig-${n}`,
    kind: "owed-slot",
    title: `Request ${n}`,
    count: 1,
    groupKey: null,
    ageBucket: "recent",
    repeatCount: 1,
    occurredAt: "2026-12-01T10:00:00.000Z",
    category: "governance",
    target: null,
  };
}

function rosterAgent(n: number, over: Record<string, unknown> = {}) {
  return {
    agentUserId: uuid(500 + n),
    name: `Agent ${n}`,
    duty: null,
    computer: null,
    lastSeenOn: null,
    live: false,
    paused: false,
    ...over,
  };
}

const STUCK = {
  key: "stuck_runs",
  status: "attention",
  headline: "stuck",
  detail: { count: 3, thresholdHours: 24 },
};

/** A pod with projects, requests, agents and stuck work: the page at rest. */
function atRest(): Record<string, Read> {
  return {
    "projects.adminList": {
      data: [
        project(1),
        project(2, {
          mainGoal: { id: uuid(90), name: "Win the first clients" },
          goalCount: 6,
          openGoalCount: 4,
          rootHealth: {
            state: "no_active_goal",
            pillarsMoving: 2,
            pillarsTotal: 3,
            pillarsEmpty: 1,
          },
        }),
      ],
    },
    "signals.countByProject": {
      data: [
        {
          projectId: uuid(1),
          status: "ok",
          count: { needsYou: 0, truncated: false },
        },
        {
          projectId: uuid(2),
          status: "ok",
          count: { needsYou: 4, truncated: false },
        },
      ],
    },
    "signals.list": { data: { signals: [signal(1), signal(2)] } },
    "agentUsers.roster": {
      data: {
        agents: [
          rosterAgent(1, { name: "Ada", live: true }),
          rosterAgent(2, {
            name: "Bo",
            duty: { slug: "crm", label: "CRM keeper", sentence: null },
            computer: { name: "devbox" },
          }),
        ],
        computers: [],
      },
    },
    "lifecycle.moving": {
      data: {
        items: [
          { work: [{ label: "Write the brief", actor: "Ada", live: true }] },
        ],
        unattached: [],
        leftBehind: null,
      },
    },
    "diagnose.global": { data: { status: "attention", sections: [STUCK] } },
  };
}

async function drawHome(role: ConsoleRole = "admin"): Promise<string> {
  const { default: HomePage } = await import("../../(admin)/home/page");
  return renderToStaticMarkup(
    <ConsoleRoleProvider role={role}>
      <HomePage />
    </ConsoleRoleProvider>
  );
}

const callsTo = (path: string) => pod.calls.filter((c) => c.path === path);
/** The calls the page really sent: a query held back is not one. */
const sentTo = (path: string) =>
  callsTo(path).filter(
    (c) => (c.options as { enabled?: boolean } | undefined)?.enabled !== false
  );

// The page's first import loads the whole Home: on a busy runner that alone
// passed a check's 5 seconds.
beforeAll(async () => {
  await import("../../(admin)/home/page");
}, 60_000);

beforeEach(() => {
  pod.reads = atRest();
  pod.calls = [];
  pod.voiceShown = false;
});

describe("the catalogs", () => {
  it("French holds every English key, with the same params", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
    expect(catalogProblems({ en: homeEn, fr: homeFr })).toEqual([]);
  });
});

describe("the projects Home, at rest", () => {
  it("draws the pill, the projects row, Needs you, Agents at work and the stuck line, in that order", async () => {
    const html = await drawHome();
    const at = [
      en["pill.placeholder"],
      en["projects.title"],
      en["needs.title"],
      en["agents.title"],
      en["stuck.door"],
    ].map((words) => html.indexOf(words));
    expect(at.every((i) => i > -1)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it("puts the project that needs the person first, with its goal and its goals closed", async () => {
    const html = await drawHome();
    expect(html.indexOf("Project 2")).toBeGreaterThan(-1);
    expect(html.indexOf("Project 2")).toBeLessThan(html.indexOf("Project 1"));
    expect(html).toContain("4 need you");
    expect(html).toContain("Goal: Win the first clients");
    expect(html).toContain("2 of 6 goals closed");
    // A project with no goal draws no line about it.
    expect(html.match(/Goal: /g)).toHaveLength(1);
    expect(html).toContain("Show all 2 projects");
    // Each card opens its project's own page.
    expect(html).toContain(`href="/projects/${uuid(2)}"`);
  });

  it("the pill is the doorway to the bar: no attach of its own, a microphone when the pod can write speech down, send is the one filled control", async () => {
    pod.voiceShown = true;
    const html = await drawHome();
    expect(html).not.toContain(barEn["attach.add"]);
    expect(html).toContain(barEn["voice.start"]);
    expect(html).toContain('data-voice-control="start"');
    // HeroUI's filled button is the one whose colour fills it: the microphone
    // is a light button, so send stays the page's one filled control.
    expect(html.match(/<button[^>]*\bbg-primary\b/g)).toHaveLength(1);
  });

  it("the pill draws no microphone while the pod cannot write speech down", async () => {
    pod.voiceShown = false;
    const html = await drawHome();
    expect(html).not.toContain(barEn["attach.add"]);
    expect(html).not.toContain("data-voice-control");
    expect(html.match(/<button[^>]*\bbg-primary\b/g)).toHaveLength(1);
  });

  it("every card of the row has the same fixed width, whatever its name and its needs-you mark", async () => {
    pod.reads["projects.adminList"] = {
      data: [
        project(1),
        project(2, {
          name: "A project whose name is much longer than its card is wide",
        }),
      ],
    };
    const html = await drawHome();
    // Reached from each card drawn: the row item that holds it.
    const items = [
      ...html.matchAll(/<li class="([^"]*)"><div data-row-id="([^"]+)"/g),
    ].map((m) => ({ id: m[2], classes: (m[1] ?? "").split(/\s+/) }));
    expect(items.map((i) => i.id)).toEqual([uuid(2), uuid(1)]);
    for (const item of items) {
      // A fixed width that the row never squeezes…
      expect(item.classes.some((c) => /^w-\[\d+px\]$/.test(c))).toBe(true);
      expect(item.classes).toContain("shrink-0");
      // …and a column that may be narrower than its content: without it the
      // card grows to its longest line and covers the next card.
      expect(item.classes).toContain("grid-cols-[minmax(0,1fr)]");
    }
    expect(items[0]?.classes).toEqual(items[1]?.classes);
    // The long name is cut on its one line, beside the needs-you mark.
    const title = html.match(
      /<div class="([^"]*)"><a[^>]*class="([^"]*)"[^>]*>A project whose name/
    );
    expect(title?.[1]?.split(/\s+/)).toContain("min-w-0");
    expect(title?.[2]?.split(/\s+/)).toContain("truncate");
    expect(html).toContain("4 need you");
  });

  it("a card says how many of its spaces are moving, read from the cards themselves", async () => {
    const html = await drawHome();
    expect(html).toContain("2 of 3 spaces moving");
    // Project 1 came with no health: it says nothing about spaces.
    expect(html.match(/spaces? moving/g)).toHaveLength(1);
    expect(callsTo("projects.get")).toEqual([]);
  });

  it("one space reads in the singular", async () => {
    pod.reads["projects.adminList"] = {
      data: [
        project(1, {
          rootHealth: { state: "healthy", pillarsMoving: 1, pillarsTotal: 1 },
        }),
      ],
    };
    expect(await drawHome()).toContain("1 of 1 space moving");
  });

  it("spaces that could not be read are said so, never as none moving", async () => {
    pod.reads["projects.adminList"] = {
      data: [project(1, { rootHealth: { status: "unavailable" } })],
    };
    const html = await drawHome();
    expect(html).toContain(en["projects.pillarsFailed"]);
    expect(html).not.toMatch(/spaces? moving/);
  });

  it("each request is a door into Requests, on that request", async () => {
    const html = await drawHome();
    expect(html).toContain("Request 1");
    expect(html).toContain('href="/review?focus=sig-1"');
    expect(html).toContain(en["needs.showAll"]);
  });

  it("a request opens on its own page (which lands on its object), with its kind as its mark", async () => {
    pod.reads["signals.list"] = {
      data: {
        signals: [
          {
            ...signal(1),
            kind: "proposal-cluster",
            class: "objectWork",
            target: { kind: "proposal", id: "p-1" },
            proposalIds: ["p-1"],
          },
        ],
      },
    };
    const html = await drawHome();
    expect(html).toContain('href="/proposal/p-1"');
    expect(html).not.toContain('href="/review?focus=sig-1"');
    expect(html).toContain("data-row-kind=");
  });

  it("says what each agent is for, where it is, what it is on and whether it is live", async () => {
    const html = await drawHome();
    expect(html).toContain("Working on: Write the brief");
    expect(html).toContain("CRM keeper · on devbox");
    expect(html).toContain("1 live");
    // Normal states are not labelled: only Live is said here.
    expect(html).not.toContain("No duty yet");
    expect(html).not.toContain("Not live");
    expect(html).toContain("Show all 2 agents");
    expect(html).toContain(`href="/agents/${uuid(501)}"`);
  });

  it("says the stuck work in one line that opens the Status page's health checks", async () => {
    const html = await drawHome();
    expect(html).toContain("3 runs still going after 24h");
    expect(html).toContain('href="/status#pod-health"');
  });

  it("holds ONE filled button: the pill's send", async () => {
    const html = await drawHome();
    const filled = html.match(/<button[^>]*\bbg-primary\b[^>]*>/g) ?? [];
    expect(filled).toHaveLength(1);
    expect(filled[0]).toContain(en["pill.send.search"]);
  });
});

describe("the reads the row makes", () => {
  it("counts what needs the person in ONE call, bounded by the count window, and never reads a project per card", async () => {
    pod.reads["projects.adminList"] = {
      data: [
        project(900, { status: "archived" }),
        ...Array.from({ length: PROJECT_COUNT_WINDOW + 4 }, (_, i) =>
          project(i)
        ),
      ],
    };
    pod.reads["signals.countByProject"] = {};
    await drawHome();
    const counts = callsTo("signals.countByProject");
    expect(counts).toHaveLength(1);
    const asked = (counts[0]!.input as { projectIds: string[] }).projectIds;
    expect(asked).toHaveLength(PROJECT_COUNT_WINDOW);
    // The count is a server fan-out, one full count per id: never asked for
    // more projects than the row draws.
    expect(asked.length).toBeLessThanOrEqual(PROJECT_ROW_CAP);
    expect(asked).toHaveLength(12);
    expect(asked).not.toContain(uuid(900));
    expect(callsTo("projects.get")).toEqual([]);
    // Non-vacuity: the recorder does see the page's reads.
    expect(callsTo("projects.adminList")).toHaveLength(1);
    expect(pod.calls.length).toBeGreaterThan(4);
  });

  it("an admin's page sends the admin list, never the member's cards", async () => {
    await drawHome("admin");
    expect(sentTo("projects.adminList")).toHaveLength(1);
    expect(sentTo("projects.cards")).toEqual([]);
  });

  it("a member's page sends the cards floored on them, never the admin list nor the pod's health", async () => {
    await drawHome("member");
    expect(sentTo("projects.cards")).toHaveLength(1);
    expect(sentTo("projects.adminList")).toEqual([]);
    expect(sentTo("diagnose.global")).toEqual([]);
    // Their own agents, never other people's.
    expect(sentTo("agentUsers.roster").map((c) => c.input)).toEqual([
      { mine: true },
    ]);
    // Non-vacuity: an admin's page asks for the pod's health and every agent.
    pod.calls = [];
    await drawHome("admin");
    expect(sentTo("diagnose.global")).toHaveLength(1);
    expect(sentTo("agentUsers.roster").map((c) => c.input)).toEqual([
      undefined,
    ]);
  });
});

describe("no project yet", () => {
  it("turns the row into one invitation that says what a project is, and still draws the rest", async () => {
    pod.reads["projects.adminList"] = { data: [] };
    pod.reads["signals.countByProject"] = {};
    const html = await drawHome();
    expect(html).toContain(en["projects.none.title"]);
    expect(html).toContain("A project is something you commit to");
    expect(html).toContain(en["projects.none.door"]);
    expect(html).not.toContain(en["projects.failed"]);
    expect(html).not.toMatch(/Show (all \d+ projects|the project)/);
    expect(html).toContain(en["needs.title"]);
    expect(html).toContain("Request 1");
    // Nothing to count: the count read is not sent.
    expect(
      (callsTo("signals.countByProject")[0]!.options as { enabled: boolean })
        .enabled
    ).toBe(false);
  });
});

describe("the first day", () => {
  const due = (over: Record<string, unknown> = {}): Read => ({
    isFetchedAfterMount: true,
    data: {
      due: true,
      next: "start:tools",
      journey: { status: "active" },
      cloud: null,
      steps: [{ id: "start:intent", done: true }],
      facts: {
        toolsInstalled: 0,
        projectsCount: 0,
        spacesCount: 0,
        agentsConnected: 0,
        waysIn: 1,
      },
      ...over,
    },
  });
  beforeEach(() => {
    pod.reads["projects.adminList"] = { data: [] };
    pod.reads["onboarding.startState"] = due();
  });

  it("the card sits between the pill and the rest, and is the only invitation", async () => {
    const html = await drawHome();
    const at = [
      en["pill.placeholder"],
      en["setup.title"],
      en["setup.tools.title"],
      en["needs.title"],
    ].map((words) => html.indexOf(words));
    expect(at.every((i) => i > -1)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(html).not.toContain(en["projects.none.title"]);
  });

  it("the one filled button is the current step's, not the pill's", async () => {
    const html = await drawHome();
    const filled = html.match(/<(?:a|button)[^>]*\bbg-primary\b[^>]*>/g) ?? [];
    expect(filled).toHaveLength(1);
    expect(filled[0]).toContain(en["setup.tools.action"]);
  });

  it("omits the empty brief and the second invitation to connect an AI", async () => {
    pod.reads["agentUsers.roster"] = { data: { agents: [], computers: [] } };
    const html = await drawHome();
    expect(html).toContain(en["setup.ai.title"]);
    expect(html).not.toContain(en["agents.none.door"]);
    expect(html).toContain('data-omit="true"');
    pod.reads["onboarding.startState"] = due({
      due: false,
      journey: { status: "completed" },
    });
    const after = await drawHome();
    expect(after).toContain(en["agents.none.door"]);
    expect(after).toContain('data-omit="false"');
  });

  it("projects that could not be read are still said under the card", async () => {
    pod.reads["projects.adminList"] = { isError: true };
    expect(await drawHome()).toContain(en["projects.failed"]);
  });

  it("the invitation is back once setup is over", async () => {
    pod.reads["onboarding.startState"] = due({
      due: false,
      journey: { status: "completed" },
    });
    expect(await drawHome()).toContain(en["projects.none.title"]);
  });
});

describe("a failed read", () => {
  it("the projects section says so, is not the invitation, and the rest still draws", async () => {
    pod.reads["projects.adminList"] = { isError: true };
    const html = await drawHome();
    expect(html).toContain(en["projects.failed"]);
    expect(html).not.toContain(en["projects.none.title"]);
    expect(html).toContain("Request 1");
    expect(html).toContain("Working on: Write the brief");
    expect(html).toContain("3 runs still going after 24h");
  });

  it("failed requests are not 'Nothing needs you'", async () => {
    pod.reads["signals.list"] = { isError: true };
    const html = await drawHome();
    expect(html).toContain(en["needs.failed"]);
    expect(html).not.toContain(en["needs.none"]);
    expect(html).toContain("Project 2");
  });

  it("no request is said as such", async () => {
    pod.reads["signals.list"] = { data: { signals: [] } };
    const html = await drawHome();
    expect(html).toContain(en["needs.none"]);
    expect(html).not.toContain(en["needs.failed"]);
  });

  it.each([
    ["admin", "/agents"],
    ["member", "/welcome?step=ai"],
  ] as const)("with no agent yet, %s is sent to %s", async (role, href) => {
    pod.reads = atRest();
    pod.reads["agentUsers.roster"] = { data: { agents: [], computers: [] } };
    const html = await drawHome(role);
    expect(html).toContain("No agent is connected yet");
    expect(html).toContain(`href="${href}"`);
  });

  it("a person's own assistant, stored with no name, is Synap AI", async () => {
    pod.reads = atRest();
    pod.reads["agentUsers.roster"] = {
      data: { agents: [rosterAgent(1, { name: null })], computers: [] },
    };
    expect(await drawHome("member")).toContain(en["agents.synapAi"]);
  });

  it("failed agents are not 'No agent is connected yet'", async () => {
    pod.reads["agentUsers.roster"] = { isError: true };
    const html = await drawHome();
    expect(html).toContain(en["agents.failed"]);
    expect(html).not.toContain("No agent is connected yet");
  });

  it("agents still draw when what they are on could not be read, and that is said", async () => {
    pod.reads["lifecycle.moving"] = { isError: true };
    const html = await drawHome();
    expect(html).toContain("Ada");
    expect(html).not.toContain("Working on:");
    expect(html).toContain(en["agents.workFailed"]);
  });

  it("a failed project count is said under the row, and no card claims zero", async () => {
    pod.reads["signals.countByProject"] = { isError: true };
    const html = await drawHome();
    expect(html).toContain("Project 1");
    expect(html).toContain(en["projects.needsFailed"]);
    // No card wears a count (the row's own name says "need you first").
    expect(html).toContain("4 need you".slice(2));
    expect(html).not.toMatch(/\d\+? needs? you/);
  });

  it("failed health checks are said on the stuck line, never read as nothing stuck", async () => {
    pod.reads["diagnose.global"] = { isError: true };
    const html = await drawHome();
    expect(html).toContain(en["stuck.failed"]);
    expect(html).not.toContain(en["stuck.door"]);
  });

  it("nothing stuck leaves the line out", async () => {
    pod.reads["diagnose.global"] = { data: { status: "ok", sections: [] } };
    const html = await drawHome();
    expect(html).not.toContain(en["stuck.door"]);
    expect(html).not.toContain(en["stuck.failed"]);
  });
});

describe("pod administration left Home for the Status and Safety pages", () => {
  const moved = (html: string) =>
    [...html.matchAll(/data-moved="([a-z-]+)"/g)].map((m) => m[1]);

  it("an admin's Home draws none of it, only the morning brief: it is about the work", async () => {
    expect(moved(await drawHome("admin"))).toEqual(["morning-brief"]);
  });

  it("the Status page draws the health checks and the glance, never the brief; Safety the security ask, first", async () => {
    const { default: StatusPage } = await import("../../(admin)/status/page");
    const { default: SafetyPage } = await import("../../(admin)/safety/page");
    const draw = (Page: () => ReactNode) =>
      renderToStaticMarkup(
        <ConsoleRoleProvider role="admin">
          <Page />
        </ConsoleRoleProvider>
      );
    const status = draw(StatusPage);
    expect(status).toContain('data-hub="status"');
    expect(moved(status)).toEqual(["health-band", "glance"]);
    // The admin's band, on the anchor Home's stuck line opens.
    expect(status).toContain('data-admin="true"');
    expect(status).toMatch(
      /id="pod-health"[^>]*>\s*<i data-moved="health-band"/
    );
    const safety = draw(SafetyPage);
    expect(safety).toContain('data-hub="safety"');
    expect(moved(safety)).toEqual(["security-nudge"]);
    expect(safety.indexOf('data-moved="security-nudge"')).toBeLessThan(
      safety.indexOf('data-slot="after"')
    );
  });

  it("a member gets the same Home: their projects, what needs them, their agents and the brief; no pod health", async () => {
    pod.reads["projects.cards"] = pod.reads["projects.adminList"]!;
    delete pod.reads["projects.adminList"];
    const html = await drawHome("member");
    expect(moved(html)).toEqual(["morning-brief"]);
    expect(html).toContain(en.description);
    expect(html).toContain(en["pill.placeholder"]);
    expect(html).toContain("Show all 2 projects");
    expect(html).toContain("Request 1");
    expect(html).toContain(en["agents.title.member"]);
    expect(html).not.toContain(en["agents.title"]);
    // Stuck work leads to the Status page, an admin's.
    expect(html).not.toContain(en["stuck.door"]);
    expect(html).not.toContain("/status");
  });

  it("every door a member's Home draws opens for a member", async () => {
    pod.reads["projects.cards"] = pod.reads["projects.adminList"]!;
    const html = await drawHome("member");
    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]!);
    // Non-vacuity: a project, a request and an agent each drew their door.
    expect(hrefs).toContain(`/open/project/${uuid(2)}`);
    expect(hrefs).toContain(`/open/agent/${uuid(501)}`);
    expect(hrefs).toContain("/review?focus=sig-1");
    const refused = hrefs.filter(
      (h) => routeAccess(h.split(/[?#]/)[0]!) !== "signed-in"
    );
    expect(refused).toEqual([]);
  });
});
