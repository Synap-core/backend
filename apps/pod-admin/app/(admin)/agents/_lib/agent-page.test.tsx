/**
 * `/agents/[id]` RENDERED (react-dom/server; pod-admin's vitest runs in node):
 * the REAL route over the REAL `AgentObject` — the body `/open/agent/:id`
 * draws — against a tRPC stub that answers the roster, the viewer and the
 * pod's members. Founder, 2026-11-03: an agent has its own page in the
 * console, like a computer. Pinned: the page is the agent's object page for
 * the id in the address, framed in the console (crumb back to Agents), with
 * its computer, its keys and its owner as doors.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({
  id: "11111111-1111-4111-8111-111111111111",
  answers: new Map<string, unknown>(),
  /** Reads that failed (lane W3: a failure is never "none"). */
  failed: new Set<string>(),
  /** The page's `?tab=` (Runs on when empty). */
  tab: "" as string,
}));

/** Every `trpc.<path>.useQuery` answers from `h.answers`, settled. */
vi.mock("../../../../lib/trpc", () => {
  const leaf = (path: string): unknown =>
    new Proxy(() => undefined, {
      get(_t, key: string) {
        if (key === "useQuery") {
          return () => {
            const data = h.answers.get(path);
            const failed = h.failed.has(path);
            return {
              data: failed ? undefined : data,
              isLoading: false,
              isSuccess: !failed && data !== undefined,
              isError: failed,
              error: failed ? { message: "boom", data: null } : null,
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
  useParams: () => ({ id: h.id }),
  useRouter: () => ({ replace() {}, push() {} }),
  usePathname: () => `/agents/${h.id}`,
  useSearchParams: () => new URLSearchParams(h.tab ? { tab: h.tab } : {}),
}));
vi.mock("../../../../lib/exit-link", () => ({
  ExitLink: ({ label }: { label: string }) => <span>{label}</span>,
}));
vi.mock("../../../_lib/object/use-reauth", () => ({
  useReauthOnUnauthorized: () => undefined,
}));

import AgentPage from "../[id]/page";
import { AgentMoveTaken } from "../../../_lib/object/views/agent-move";
import { OFFICIAL_AGENT_DUTIES } from "@synap-core/types/agents";
import { ACCESS_AREAS } from "@synap-core/types/grants";

const OWNER = "22222222-2222-4222-8222-222222222222";
const COMPUTER = "33333333-3333-4333-8333-333333333333";
const OTHER = "55555555-5555-4555-8555-555555555555";

beforeEach(() => {
  h.tab = "";
});

function answer() {
  h.answers.set("users.me", { id: "44444444-4444-4444-8444-444444444444" });
  h.answers.set("workspaces.listPodMembers", [
    { id: OWNER, name: "Ada Lovelace", email: "ada@example.com" },
  ]);
  h.answers.set("agentUsers.list", [
    {
      id: h.id,
      name: "Build worker",
      lastSeenAt: null,
      host: null,
      activeKeys: 1,
      pendingKeys: 0,
      revokedKeys: 0,
      origin: "cli",
      createdByUserId: OWNER,
      hostComputer: { id: COMPUTER, name: "Build box" },
    },
    {
      id: OTHER,
      name: "Other worker",
      lastSeenAt: null,
      host: null,
      activeKeys: 1,
      pendingKeys: 0,
      revokedKeys: 0,
      origin: "cli",
      createdByUserId: OWNER,
      hostComputer: null,
    },
  ]);
}

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

describe("/agents/[id] — the agent's page in the console", () => {
  it("draws the agent of the address as its object page", () => {
    answer();
    const html = renderToStaticMarkup(<AgentPage />);
    expect(text(html)).toContain("Build worker");
    // The agent of the address, never another one on the roster.
    expect(text(html)).not.toContain("Other worker");
  });

  it("is framed in the console: a crumb back to Agents", () => {
    answer();
    const html = renderToStaticMarkup(<AgentPage />);
    expect(html).toMatch(/href="\/agents"[^>]*>\s*Agents\s*</);
  });

  it("opens its computer, its keys and its owner from the page", () => {
    answer();
    const html = renderToStaticMarkup(<AgentPage />);
    expect(html).toContain(`href="/devices/${COMPUTER}"`);
    expect(html).toContain(`href="/keys?q=Build%20worker"`);
    expect(html).toContain(`href="/members?focus=${OWNER}"`);
    expect(text(html)).toContain("Ada Lovelace");
  });

  // L8 (focus wave 4 Nov): pause existed in the API (`agentUsers.setPaused`)
  // and on the desktop, but pod admin, which runs the agents, had no door.
  // L8 → 11 Dec 2026: Pause / Resume sit in the header (who it is and its
  // state); the state is a word only when it is the exception (Paused).
  it("pauses an agent its viewer may manage, from the header, and says when it is paused", () => {
    answer();
    const rows = h.answers.get("agentUsers.list") as Array<
      Record<string, unknown>
    >;
    rows[0] = { ...rows[0], pausedAt: null, viewerCanDisconnect: true };
    let html = renderToStaticMarkup(<AgentPage />);
    let head = text(html.slice(0, html.indexOf("</header>")));
    expect(head).toMatch(/\bPause\b/);
    // Not paused: no "Paused" word anywhere, and no engine words.
    expect(text(html)).not.toMatch(
      /\bPaused\b|refused when named|keys keep working/
    );

    rows[0] = {
      ...rows[0],
      pausedAt: "2026-11-05T09:00:00Z",
      viewerCanDisconnect: true,
    };
    html = renderToStaticMarkup(<AgentPage />);
    head = text(html.slice(0, html.indexOf("</header>")));
    expect(head).toContain("Paused");
    expect(head).toMatch(/\bResume\b/);
  });

  it("shows the pause to a viewer who may not change it, with no button", () => {
    answer();
    const rows = h.answers.get("agentUsers.list") as Array<
      Record<string, unknown>
    >;
    rows[0] = {
      ...rows[0],
      pausedAt: "2026-11-05T09:00:00Z",
      viewerCanDisconnect: false,
    };
    const page = text(renderToStaticMarkup(<AgentPage />));
    expect(page).toContain("Paused");
    expect(page).not.toMatch(/\bResume\b/);
  });
});

// 29 Nov 2026 (no more duplicate agents): its owner moves the SAME agent to
// another of their computers from its page.
describe("/agents/[id] — Move to a computer", () => {
  const asOwner = () => {
    answer();
    h.failed.clear();
    h.answers.set("users.me", { id: OWNER });
  };

  // UX review round 3 (11 Dec 2026): the computer is said ONCE (its fact);
  // moving it is one step away, behind Runs on's Move.
  it("its owner sees where it runs once, and the computers it can move to", () => {
    asOwner();
    h.answers.set("agentUsers.moveTargets", {
      current: { id: COMPUTER, name: "Build box" },
      computers: [{ id: OTHER, name: "MacBook-Pro" }],
    });
    const html = renderToStaticMarkup(<AgentPage />);
    expect(html).toContain('data-testid="agent-move"');
    expect(html).toContain("data-agent-move-door");
    const body = text(html.slice(html.indexOf("</header>")));
    expect(body.match(/Build box/g)?.length).toBe(1);
    expect(body).not.toContain("Runs on Build box.");
    expect(body).toContain("Move to a computer");
  });

  it("a failed read says so with a retry, never 'runs on no computer'", () => {
    asOwner();
    h.failed.add("agentUsers.moveTargets");
    const page = text(renderToStaticMarkup(<AgentPage />));
    expect(page).toContain("Couldn’t read the computers it can move to.");
    expect(page).not.toContain("Runs on no computer.");
    h.failed.clear();
  });

  it("is offered to a pod admin who does not own it (the console is pod-admin only)", () => {
    answer();
    h.failed.clear();
    // On no computer: the move door is open and says so (on one, its fact
    // names the computer and the door stays closed).
    const list = h.answers.get("agentUsers.list") as Array<{ id: string }>;
    h.answers.set(
      "agentUsers.list",
      list.map((r) => (r.id === h.id ? { ...r, hostComputer: null } : r))
    );
    h.answers.set("agentUsers.moveTargets", {
      current: null,
      computers: [{ id: COMPUTER, name: "Build box" }],
    });
    const html = renderToStaticMarkup(<AgentPage />);
    expect(html).toContain('data-testid="agent-move"');
    expect(text(html)).toContain("Runs on no computer.");
  });

  // The founder's dead end (29 Nov 2026): "Retire it" freed nothing, and a
  // computer-less agent had no Job section. A held place shows the way out.
  const HOLDER = {
    id: "77777777-7777-4777-8777-777777777777",
    name: "Claude Code",
  };
  const taken = (mayGiveJob: boolean) =>
    renderToStaticMarkup(
      <AgentMoveTaken
        holder={HOLDER}
        computerName="MacBook-Pro"
        mayGiveJob={mayGiveJob}
        jobRole={null}
        onJobRole={() => undefined}
        pending={false}
        error={null}
        onGiveJob={() => undefined}
      />
    );

  it("a held place says what frees it, and its owner gives it a duty from the picker and moves it", () => {
    h.answers.set("agentUsers.duties", { duties: OFFICIAL_AGENT_DUTIES });
    const html = taken(true);
    const page = text(html);
    expect(page).toContain(
      "Claude Code already runs on MacBook-Pro in this place. To free it, give one of them a duty, or remove one of them."
    );
    expect(page).toContain("doesn’t free its place");
    expect(page).not.toMatch(/retire/i);
    expect(page).toContain("Its duty on MacBook-Pro");
    // The ONE picker, not free text: each duty with its sentence.
    expect(html).toContain('data-testid="duty-picker"');
    expect(page).toContain("Reviewer");
    expect(page).toContain(
      "Reads others’ work and says what must change; never ships."
    );
    expect(page).toContain("Add a duty…");
    expect(html).not.toContain("e.g. CRM worker");
    expect(page).toContain("Same agent and key: nothing is reconnected.");
    expect(page).toContain("Give it this duty and move it");
    // Or give the holder a duty, on its own page's Duty section.
    expect(html).toContain(`href="/agents/${HOLDER.id}#job"`);
    expect(page).toContain("Or give Claude Code a duty");
    h.answers.delete("agentUsers.duties");
  });

  it("a pod admin who does not own it opens the holder, with no duty to give", () => {
    const html = taken(false);
    const page = text(html);
    expect(page).not.toContain("Give it this duty and move it");
    expect(page).not.toContain("Its duty on");
    expect(html).toContain(`href="/agents/${HOLDER.id}"`);
    expect(page).toContain("Open Claude Code");
  });
});

describe("/agents/[id] — What it may do (lane W3)", () => {
  const TOOL = "66666666-6666-4666-8666-666666666666";
  const approval = (over: Record<string, unknown>) => ({
    id: "rule-1",
    principalKind: "agent",
    agentUserId: h.id,
    agentLabel: "Build worker",
    principalClass: null,
    scopeKind: "pod",
    workspaceId: null,
    targetKind: "capability",
    targetPattern: "apify_run_actor",
    targetProfile: null,
    verdict: "auto",
    sourceProposalId: null,
    createdBy: "user:owner",
    ...over,
  });

  // UX review r2 (14 Dec 2026): read here, their home is Permissions ›
  // Exceptions. Where (or what) and the shared verdict; no row repeats the
  // agent, its origin or a Take back; one door, filtered to this agent.
  it("reads its exceptions: its posture where it differs, then its own approvals, one door", () => {
    answer();
    h.failed.clear();
    h.answers.set("agentUsers.governance", {
      writeMode: "ask-first",
      line: "Every change asks you first.",
      effective: null,
      askFirst: true,
      postures: {
        pod: "ask-first",
        spaces: [
          { workspaceId: "w-brand", name: "Brand", posture: "ask-first" },
        ],
      },
      podDefaultEnabled: true,
    });
    h.answers.set("governanceRules.listAll", {
      rules: [
        approval({}),
        approval({ id: "rule-other", agentUserId: OTHER }),
        approval({
          id: "rule-posture",
          createdBy: "system:settings-mirror:owner",
        }),
      ],
    });
    h.answers.set("capabilities.catalog", [
      {
        id: TOOL,
        name: "Apify",
        verbs: [
          {
            verbId: "apify_run_actor",
            skillId: null,
            label: "apify_run_actor",
          },
        ],
      },
    ]);
    h.answers.set("capabilities.compositions", []);
    h.tab = "may";
    const html = renderToStaticMarkup(<AgentPage />);
    h.answers.delete("agentUsers.governance");
    const page = text(html.slice(html.indexOf("</header>")));
    expect(page).toContain("Exceptions");
    expect(html).toContain("data-agent-approvals");
    // Its posture: Everywhere, then the space of its own, each Asks first.
    expect(html).toContain('data-row-id="pod"');
    expect(html).toContain('data-row-id="space:w-brand"');
    expect(page).toMatch(/Everywhere Its writes Asks first/);
    expect(page).toMatch(/Brand Its writes Asks first/);
    // Its own approval: the action and its verdict, opening its line there.
    expect(html).toContain('data-row-id="rule-1"');
    expect(html).toContain(
      `data-row-href="/approvals?agent=${h.id}&amp;focus=rule-1"`
    );
    expect(page).toContain("(Apify)");
    expect(page).toContain("Goes ahead");
    expect(page).not.toContain("apify_run_actor");
    expect(html).not.toContain('data-row-id="rule-other"');
    // The posture's mirror rows are its posture rows above, never twice.
    expect(html).not.toContain('data-row-id="rule-posture"');
    // Read-only: no Take back, no tool door, no "who ·" or "From:" on a row.
    expect(page).not.toMatch(/Take back|Its tool|Build worker ·|From:/);
    expect(page).not.toContain("Pod-wide");
    expect(page).not.toContain("Normal");
    expect(page).not.toContain("pod default in Settings");
    // ONE door: Permissions › Exceptions, filtered to this agent.
    expect(
      // A door's href (never a row's data-row-href).
      html.match(new RegExp(` href="/approvals\\?agent=${h.id}"`, "g"))?.length
    ).toBe(1);
    expect(page).toContain("Permissions › Exceptions");
    // Its posture's home is this page (lead, 14 Dec 2026): ONE quiet Change,
    // on the Everywhere row; an approval's way back is in its ⋯ menu.
    expect(html.match(/data-agent-writes-change/g)?.length).toBe(1);
    expect(html).toMatch(
      /data-row-id="pod"[^]*?data-agent-writes-change[^]*?data-row-id="space:w-brand"/
    );
    expect(html).toMatch(/data-row-id="rule-1"[^]*?aria-label="More for /);
  });

  it("a failed read says so with a retry, never 'no approval'", () => {
    answer();
    h.failed.clear();
    h.failed.add("governanceRules.listAll");
    h.tab = "may";
    const html = renderToStaticMarkup(<AgentPage />);
    expect(html).toContain("data-approvals-failed");
    expect(text(html)).toContain("Couldn’t load its exceptions.");
    expect(text(html)).not.toContain("No exception");
    h.failed.clear();
  });
});

// Access in pod admin P1 (design 8a6437cb 2A): the Mac case. Its own limits
// and key allow See in Agents and tools; its computer holds it at None.
describe("/agents/[id] — What it can do", () => {
  const MAC = { kind: "computer", id: COMPUTER, name: "Build box" };
  const KEY = { kind: "key", id: "k-1", name: "Build worker@Build box" };
  const none = (area: string) => ({
    area,
    level: "none",
    partial: false,
    places: [],
    source: null,
    clippedBy: null,
  });

  it("says which computer caps it, as a door, and what its own allows in the tooltip", () => {
    answer();
    h.answers.set("access.forHolder", {
      holder: { kind: "agent", id: h.id, name: "Build worker" },
      state: "limited",
      sentence: "Reads everything, changes records.",
      areas: [
        {
          area: "records",
          level: "change",
          partial: false,
          places: [{ kind: "unbounded" }],
          source: KEY,
          clippedBy: null,
        },
        none("content"),
        none("work"),
        none("activity"),
        none("schema"),
        {
          area: "agents",
          level: "none",
          partial: false,
          places: [],
          source: MAC,
          clippedBy: { source: MAC, wanted: "see" },
        },
        none("secrets"),
      ],
      where: { anywhere: true, spaces: [], projectIds: [] },
      lines: [],
      ceiling: { source: MAC, levels: {} },
      hosted: null,
      mayChange: true,
      changeDoor: "editor",
    });
    h.tab = "may";
    const html = renderToStaticMarkup(<AgentPage />);
    h.answers.delete("access.forHolder");
    expect(text(html)).toContain("What it can do");
    expect(text(html)).toContain("Capped by Build box");
    expect(html).toContain("Its own allows See");
    expect(html).toContain(`href="/devices/${COMPUTER}"`);
    // Its own key is every row's default source: never a "key: …" chip.
    expect(text(html)).not.toContain("key: Build worker@Build box");
    // UX review r3: every area on the shared scale, Secrets as None, never
    // folded into "Can't touch"; then what it may never do, as the verdict.
    expect(text(html)).not.toContain("Can’t touch");
    for (const area of [
      "records",
      "content",
      "work",
      "activity",
      "schema",
      "agents",
      "secrets",
    ])
      expect(html).toContain(`data-area="${area}"`);
    expect(html).toMatch(/data-area="secrets" data-level="none"/);
    expect(html).toContain("data-never");
    expect(text(html)).toContain("Delete or approve");
  });
});

// UX review r3 (13 Dec 2026): May do said its role twice ("Role", then
// "What it can do" with the same line and Change). Now ONE card: the role,
// its Change, every area on the shared scale and what it may never do.
describe("/agents/[id] — May do: the role said once", () => {
  it("heads the areas with its role, with Change on it, never a second card", () => {
    answer();
    h.failed.clear();
    h.answers.set("grantRoles.list", []);
    h.answers.set("grantRoles.holders", {
      canManage: true,
      scope: "pod",
      roles: [
        {
          roleId: "full-access",
          stored: false,
          match: "value",
          holders: [{ kind: "agent", id: h.id, name: null }],
        },
      ],
    });
    const full = (area: string) => ({
      area,
      level: "full",
      partial: false,
      places: [{ kind: "unbounded" }],
      source: null,
      clippedBy: null,
    });
    h.answers.set("access.forHolder", {
      holder: { kind: "agent", id: h.id, name: "Build worker" },
      state: "full",
      sentence: "Everything.",
      // Arrives out of order: the rows still follow ACCESS_AREAS.
      areas: [
        "records",
        "content",
        "activity",
        "work",
        "agents",
        "schema",
        "secrets",
      ].map(full),
      where: { anywhere: true, spaces: [], projectIds: [] },
      lines: [],
      ceiling: null,
      hosted: null,
      mayChange: true,
      changeDoor: "editor",
    });
    h.tab = "may";
    try {
      const html = renderToStaticMarkup(<AgentPage />);
      const body = text(html.slice(html.indexOf("</header>")));
      expect(html).toContain("data-agent-role");
      expect(body).toContain("Role");
      expect(body).not.toContain("What it can do");
      expect(body.match(/Full access/g)?.length).toBe(1);
      expect(body.match(/\bChange\b/g)?.length).toBe(1);
      expect(html).toContain('href="/permissions/roles/full-access"');
      // Full everywhere: nothing it may never do.
      expect(html).not.toContain("data-never");
      // The ONE area order, the one Permissions draws (review r3, 14 Dec).
      const rows = [...html.matchAll(/data-area="(\w+)"/g)];
      expect(rows.map((m) => m[1])).toEqual(ACCESS_AREAS.map((a) => a.id));
    } finally {
      h.answers.delete("access.forHolder");
      h.answers.delete("grantRoles.list");
      h.answers.delete("grantRoles.holders");
    }
  });
});

// MUST 9 (audit, 10 Dec 2026): why an agent can't start was buried in its
// facts with a bare `<code>`. It leads the page: a mark in its header, then
// the fix, the command its computer runs for ITS OS (with its Copy), and the
// page the fix names.
describe("/agents/[id] — an agent that can't start", () => {
  const wake = (why: string) =>
    h.answers.set("agentUsers.roster", {
      agents: [
        {
          agentUserId: h.id,
          template: {
            slug: "claude-code",
            label: "Claude Code",
            version: null,
            wake: null,
            run: null,
          },
          wake: { state: "cant_wake", how: null, why },
        },
      ],
      computers: [],
    });
  const header = (html: string) => html.slice(0, html.indexOf("</header>"));

  it("nothing on its computer starts agents: header mark, the fix, its OS's command, its computer's card", () => {
    answer();
    wake("no_waker");
    h.answers.set("machines.list", [
      { id: COMPUTER, name: "Build box", platform: "win32" },
    ]);
    try {
      const html = renderToStaticMarkup(<AgentPage />);
      expect(text(header(html))).toContain(
        "Can’t start · Nothing can start it yet"
      );
      const page = text(html);
      expect(page).toContain("To start it");
      expect(page).toContain(
        "Nothing on its computer starts agents yet. Set that computer up to start its agents."
      );
      // Windows is never handed the macOS/Linux service command.
      expect(html).toContain(">npx @synap-core/cli@next waker</code>");
      expect(html).not.toContain("synap waker install");
      expect(html).toContain(
        'aria-label="Copy npx @synap-core/cli@next waker"'
      );
      expect(html).toContain(`href="/devices/${COMPUTER}#start-agents"`);
      // The fix is not a fact any more, and never a bare <code> there.
      expect(html).not.toContain("bg-content2 px-1.5 py-0.5 font-mono");
      // The fix comes before the tabs (what drives it first).
      expect(page.indexOf("To start it")).toBeLessThan(page.indexOf("Runs on"));
    } finally {
      h.answers.delete("agentUsers.roster");
      h.answers.delete("machines.list");
    }
  });

  it("its computer's OS not readable here: no guessed command, the door to its computer's card", () => {
    answer();
    wake("no_waker");
    try {
      const html = renderToStaticMarkup(<AgentPage />);
      expect(html).not.toContain("@synap-core/cli@next waker");
      expect(html).toContain(`href="/devices/${COMPUTER}#start-agents"`);
    } finally {
      h.answers.delete("agentUsers.roster");
    }
  });

  // Review of #1808: the act is offered only to a viewer who can do it; since
  // 11 Dec 2026 a paused agent's Resume is the header's primary, once.
  it("paused: Resume from the header, for a viewer who may; none for one who may not", () => {
    answer();
    wake("paused");
    try {
      const mine = (
        h.answers.get("agentUsers.list") as Array<Record<string, unknown>>
      )[0]!;
      mine.viewerCanDisconnect = true;
      mine.pausedAt = "2026-12-01T00:00:00.000Z";
      let html = renderToStaticMarkup(<AgentPage />);
      let page = text(html);
      expect(page).toContain("To start it");
      expect(text(header(html))).toMatch(/\bResume\b/);
      // Once: the fix section does not offer a second Resume.
      expect(page).not.toContain("Resume Build worker");
      mine.viewerCanDisconnect = false;
      html = renderToStaticMarkup(<AgentPage />);
      page = text(html);
      expect(page).toContain("To start it");
      // The fix still says what resumes it; no button does it for them.
      expect(text(header(html))).not.toMatch(/\bResume\b/);
      expect(page).not.toContain("Resume Build worker");
    } finally {
      h.answers.delete("agentUsers.roster");
    }
  });

  it("on no computer: the fix moves it, from its Computer section, with no command", () => {
    answer();
    wake("no_computer");
    h.answers.set("agentUsers.moveTargets", {
      current: null,
      computers: [{ id: COMPUTER, name: "Build box" }],
    });
    try {
      const html = renderToStaticMarkup(<AgentPage />);
      const page = text(html);
      expect(page).toContain(
        "It is on no computer. Move it onto the computer that has its program."
      );
      expect(page).toContain("Move it to a computer");
      expect(html).toContain('id="computer"');
      expect(html).not.toContain("@synap-core/cli");
    } finally {
      h.answers.delete("agentUsers.roster");
      h.answers.delete("agentUsers.moveTargets");
    }
  });

  it("an agent that can start: no mark, no fix section", () => {
    answer();
    h.answers.set("agentUsers.roster", {
      agents: [
        {
          agentUserId: h.id,
          template: null,
          wake: { state: "can_wake", how: "runner", why: null },
        },
      ],
      computers: [],
    });
    try {
      const html = renderToStaticMarkup(<AgentPage />);
      expect(html).not.toContain('data-agent="cant-start"');
      expect(text(html)).not.toContain("To start it");
      expect(text(html)).toContain("Can start");
    } finally {
      h.answers.delete("agentUsers.roster");
    }
  });
});
