/**
 * Synap AI in pod admin Agents (founder, 3 Dec 2026: "the UI don't show me
 * all those permissions, we need to consolidate this on pod-admin"). RENDERED
 * (react-dom/server; pod-admin's vitest runs in node) over a tRPC stub that
 * records every query's input, so the assertions are about which holder the
 * page READS, not about a shape it declares.
 *
 * Pinned:
 *  - Agents lists the person's Synap AI first, named "Synap AI", once (its
 *    roster row, named by a generated address, is lifted out);
 *  - its page reads and changes ITS KEY's grant (decision 9bd40dfc: a turn
 *    reads under that one grant), never the agent's limits;
 *  - Change opens the ONE access chooser on that same key (saved through
 *    `apiKeys.setGrants`, the one writer, and its posture), never the
 *    kind-by-kind grid;
 *  - the editor offers a row for EVERY family of the grant catalog (derived
 *    from `GRANT_SUBJECT_CATALOG`, itself pinned to the access layer's read
 *    subjects by the api tripwire `grant-catalog-coverage`), and the space
 *    limit.
 * NOT covered: a click (no DOM here); the chooser's clicks and what it
 * sends are `_lib/access/agent-access-chooser.dom.test.tsx`.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({
  id: "11111111-1111-4111-8111-111111111111",
  answers: new Map<string, unknown>(),
  /** Every `useQuery` call: its path and input. */
  reads: [] as Array<{ path: string; input: unknown }>,
  /** The props the key editor was opened with. */
  editor: [] as Array<Record<string, unknown>>,
  /** The props the access chooser was opened with. */
  chooser: [] as Array<Record<string, unknown>>,
  /** Open the Synap AI editor on render (no click in node). */
  choosing: false,
  /** The agent page's `?tab=` (Runs on when empty). */
  tab: "" as string,
}));

vi.mock("../../../../lib/trpc", () => {
  const leaf = (path: string): unknown =>
    new Proxy(() => undefined, {
      get(_t, key: string) {
        if (key === "useQuery") {
          return (input: unknown) => {
            h.reads.push({ path, input });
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
  useParams: () => ({ id: h.id }),
  useRouter: () => ({ replace() {}, push() {} }),
  usePathname: () => "/agents",
  useSearchParams: () => new URLSearchParams(h.tab ? { tab: h.tab } : {}),
}));
vi.mock("../../../../lib/exit-link", () => ({
  ExitLink: ({ label }: { label: string }) => <span>{label}</span>,
}));
vi.mock("../../../_lib/object/use-reauth", () => ({
  useReauthOnUnauthorized: () => undefined,
}));
// The editor is a modal (it draws nothing in node): record what it was given.
vi.mock("../../keys/_lib/key-permissions-modal", () => ({
  KeyPermissionsModal: (props: Record<string, unknown>) => {
    h.editor.push(props);
    return <div data-testid="key-editor">{String(props.keyId)}</div>;
  },
}));
// The chooser's dialog is a modal (it draws nothing in node): record what it
// was given; its inline form (the connect step) renders for real.
vi.mock("../../../_lib/access/agent-access-chooser", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../_lib/access/agent-access-chooser")
    >();
  return {
    AgentAccessChooser: (
      props: Parameters<typeof actual.AgentAccessChooser>[0]
    ) => {
      h.chooser.push(props as unknown as Record<string, unknown>);
      return props.variant === "inline" ? (
        <actual.AgentAccessChooser {...props} />
      ) : props.isOpen ? (
        <div data-testid="access-chooser">{String(props.keyId)}</div>
      ) : null;
    },
  };
});
// `SynapAiAccess` opens its editor from a click; in node, open it on render.
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const useState = ((init: unknown) =>
    init === false && h.choosing
      ? [true, () => undefined]
      : actual.useState(init)) as typeof actual.useState;
  return { ...actual, default: { ...actual, useState }, useState };
});

import { navHref } from "../../../../lib/console-nav";
import AgentsRoute from "../page";
import { ConsoleRoleProvider } from "../../components/side-nav-role";
import AgentPage from "../[id]/page";
import { SynapAiAccess } from "../../../_lib/access/synap-ai-access";
import { KeySections } from "../../keys/_lib/key-sections";
import {
  AI_READ_PROPOSE_ROLE_ID,
  EVERY_KIND_ROW_LABEL,
  GRANT_SUBJECT_CATALOG,
  grantActionLabel,
  grantSubjectLabel,
  isKindQualifiedGrantSubject,
} from "@synap-core/types/grants";

// These are the admin page's rules; a member gets another page.
const AgentsPage = () => (
  <ConsoleRoleProvider role="admin">
    <AgentsRoute />
  </ConsoleRoleProvider>
);

const ME = "44444444-4444-4444-8444-444444444444";
const KEY = "e34d39dc-a912-4fec-86aa-d3b7affd1f7c";
const OTHER = "55555555-5555-4555-8555-555555555555";
const ADDRESS = "agent-orchestrator-11111111@synap.agent";

function answer() {
  h.reads.length = 0;
  h.editor.length = 0;
  h.chooser.length = 0;
  h.choosing = false;
  h.tab = "";
  h.answers.clear();
  h.answers.set("users.me", { id: ME });
  h.answers.set("workspaces.listPodMembers", [
    { id: ME, name: "Ada Lovelace", email: "ada@example.com" },
  ]);
  h.answers.set("synapAi.status", {
    connected: true,
    paused: false,
    keyId: KEY,
    agentUserId: h.id,
    grants: [{ permissions: ["entity.*.read"], workspaceIds: null }],
  });
  h.answers.set("agentUsers.list", [
    {
      id: h.id,
      name: null,
      email: ADDRESS,
      lastSeenAt: null,
      host: null,
      activeKeys: 1,
      pendingKeys: 0,
      revokedKeys: 0,
      origin: "system",
      direction: "house",
      isPersonalAgent: true,
      createdByUserId: ME,
      hostComputer: null,
      // As `agentUsers.list` sends it: never paused, its owner may pause it.
      pausedAt: null,
      viewerCanDisconnect: true,
    },
    {
      id: OTHER,
      name: "Build worker",
      lastSeenAt: null,
      host: null,
      activeKeys: 1,
      pendingKeys: 0,
      revokedKeys: 0,
      origin: "cli",
      createdByUserId: ME,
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

const holdersRead = () =>
  h.reads
    .filter((r) => r.path === "access.forHolder")
    .map((r) => r.input as { kind: string; id: string });

describe("Agents: the person's Synap AI comes first, as Synap AI", () => {
  it("names it Synap AI once, never by its generated address, above the others", () => {
    answer();
    const page = text(renderToStaticMarkup(<AgentsPage />));
    expect(page).toContain("Your AI");
    // Once: its roster row (a generated address) is lifted out of the groups.
    expect(page.match(/Synap AI\b/g)?.length).toBe(1);
    expect(page).not.toContain(ADDRESS);
    expect(page.indexOf("Your AI")).toBeLessThan(page.indexOf("Build worker"));
  });

  it("its row's role is the pod's answer for its own key, never its limits read here", () => {
    answer();
    h.answers.set("grantRoles.list", []);
    h.answers.set("grantRoles.holders", {
      canManage: true,
      scope: "pod",
      roles: [
        {
          roleId: AI_READ_PROPOSE_ROLE_ID,
          stored: false,
          match: "value",
          holders: [{ kind: "agent", id: h.id, name: null }],
        },
      ],
    });
    const page = text(renderToStaticMarkup(<AgentsPage />));
    expect(page).toContain("Normal");
    expect(page).not.toContain("Same access as");
    // No per-row access read any more: one roles read answers every row.
    expect(holdersRead()).toEqual([]);
  });
});

describe("/agents/[id] for Synap AI: what it may do is its key's grant", () => {
  it("is titled Synap AI, and reads its key, never the agent's limits", () => {
    answer();
    h.tab = "may";
    const page = text(renderToStaticMarkup(<AgentPage />));
    expect(page).toContain("Synap AI");
    expect(page).not.toContain(ADDRESS);
    expect(holdersRead()).toContainEqual({ kind: "key", id: KEY });
    expect(holdersRead()).not.toContainEqual({ kind: "agent", id: h.id });
  });

  it("offers no duty, computer move or disconnect: pause is how it stops", () => {
    answer();
    const page = text(renderToStaticMarkup(<AgentPage />));
    expect(page).not.toMatch(/\bDisconnect\b|\bDuty\b|Move to a computer/);
    expect(page).toMatch(/\bPause\b/);
  });

  it("any other agent keeps its own access section (agent holder)", () => {
    answer();
    h.tab = "may";
    h.id = OTHER;
    try {
      renderToStaticMarkup(<AgentPage />);
      expect(holdersRead()).toContainEqual({ kind: "agent", id: OTHER });
      expect(holdersRead()).not.toContainEqual({ kind: "key", id: KEY });
    } finally {
      h.id = "11111111-1111-4111-8111-111111111111";
    }
  });

  it("Change opens the one access chooser on THAT key and its agent, never the grid", () => {
    answer();
    h.choosing = true;
    const html = renderToStaticMarkup(<SynapAiAccess keyId={KEY} />);
    expect(html).toContain('data-testid="access-chooser"');
    expect(html).not.toContain('data-testid="key-editor"');
    expect(h.editor).toHaveLength(0);
    expect(h.chooser.at(-1)).toMatchObject({
      keyId: KEY,
      agentUserId: h.id,
      name: "Synap AI",
      isOpen: true,
    });
    // Never offered Full access: an AI is no person's own key.
    expect(h.chooser.at(-1)!.personKey).toBeFalsy();
  });
});

describe("the editor offers every family, and the space limit", () => {
  const draft = { name: "", uses: [], grant: { permissions: [] } };
  const html = renderToStaticMarkup(
    <KeySections
      sections={["access", "where"]}
      draft={draft}
      onChange={() => undefined}
      kinds={[]}
      spaces={[{ id: "ws-1", name: "Builder" }]}
      projects={[]}
    />
  );

  it("draws a Read box for every catalog family (non-vacuity: the catalog is the access layer's)", () => {
    const families = GRANT_SUBJECT_CATALOG.filter((s) =>
      s.actions.includes("read")
    );
    expect(families.length).toBeGreaterThanOrEqual(30);
    const missing = families
      .map((s) =>
        isKindQualifiedGrantSubject(s.subject)
          ? EVERY_KIND_ROW_LABEL
          : grantSubjectLabel(s.subject)
      )
      .filter(
        (label) =>
          !html.includes(`aria-label="${grantActionLabel("read")} ${label}"`)
      );
    expect(missing).toEqual([]);
  });

  it("includes the families a Synap AI turn was refused (track: Goals)", () => {
    const refused = [
      "project",
      "session",
      "track",
      "proposal",
      "document",
      "relation",
      "preference",
    ];
    for (const subject of refused)
      expect(html, subject).toContain(
        `aria-label="Read ${grantSubjectLabel(subject)}"`
      );
    expect(grantSubjectLabel("track")).toBe("Goals");
    expect(html).toContain(`aria-label="Create Goals"`);
  });

  it("offers the space limit beside them", () => {
    const page = text(html);
    expect(page).toContain("Spaces");
    expect(page).toContain("Builder");
  });
});

// Variant A (founder, 10–11 Dec 2026): grouped by how each agent runs, the
// person's own AI pinned first. Never the words internal / external.
describe("Agents: grouped by how they run", () => {
  const TWIN = "66666666-6666-4666-8666-666666666666";
  const MAC = "77777777-7777-4777-8777-777777777777";
  const CURSOR = "88888888-8888-4888-8888-888888888888";
  const grouped = () => {
    answer();
    const rows = h.answers.get("agentUsers.list") as Array<
      Record<string, unknown>
    >;
    rows[1] = {
      ...rows[1],
      hostComputer: { id: MAC, name: "Ada’s MacBook" },
      lastSeenAt: new Date().toISOString(),
    };
    rows.push(
      {
        id: TWIN,
        name: "Capture agent",
        builtIn: true,
        activeKeys: 0,
        pendingKeys: 0,
        revokedKeys: 0,
        origin: "system",
        direction: "house",
        createdByUserId: null,
        hostComputer: null,
      },
      {
        id: CURSOR,
        name: "Cursor",
        activeKeys: 1,
        pendingKeys: 1,
        revokedKeys: 0,
        origin: "cli",
        createdByUserId: ME,
        hostComputer: null,
      }
    );
    return text(renderToStaticMarkup(<AgentsPage />));
  };

  it("draws Your AI, then Managed by Synap, On a computer and Connects by itself, each agent in its own", () => {
    const page = grouped();
    const at = (s: string) => page.indexOf(s);
    expect(at("Your AI")).toBeGreaterThan(-1);
    expect(at("Your AI")).toBeLessThan(at("Managed by Synap"));
    expect(at("Managed by Synap")).toBeLessThan(at("Capture agent"));
    expect(at("Capture agent")).toBeLessThan(at("On a computer"));
    expect(at("On a computer")).toBeLessThan(at("Build worker"));
    expect(at("Build worker")).toBeLessThan(at("Connects by itself"));
    expect(at("Connects by itself")).toBeLessThan(at("Cursor"));
    expect(page).toContain("Ada’s MacBook");
    expect(page).not.toMatch(/\b(internal|external)\b/i);
  });

  it("marks the exception, not the default: a word only where the reader is needed", () => {
    const page = grouped();
    // Cursor's key waits on the person: its word, and the banner to Review.
    expect(page).toContain("Needs your OK");
    expect(page).toContain("1 agent needs your OK");
    // A healthy agent never says "Active"; the pod's own says who it is for.
    expect(page).not.toMatch(/\bActive\b/);
    expect(page).toContain("The pod");
  });

  it("one control row: search, Works for, Status and the one primary, Add agent", () => {
    answer();
    const rows = h.answers.get("agentUsers.list") as Array<
      Record<string, unknown>
    >;
    rows.push({
      id: CURSOR,
      name: "Cursor",
      activeKeys: 1,
      pendingKeys: 1,
      revokedKeys: 0,
      origin: "cli",
      createdByUserId: null,
      hostComputer: null,
    });
    rows.push({
      id: TWIN,
      name: "Capture agent",
      builtIn: true,
      origin: "system",
      direction: "house",
      createdByUserId: null,
      hostComputer: null,
    });
    const html = renderToStaticMarkup(<AgentsPage />);
    // One chip per filter, its name its accessible name (page grammar §9).
    expect(html).toContain('aria-label="Works for: Works for anyone');
    expect(html).toContain('aria-label="Status: Any status');
    expect(text(html)).toContain("Add agent");
  });
});

// A person's Synap AI with no access yet (unset, synap-ai-ceiling.ts): the
// one access chooser, inline, with Normal chosen, then Connect; the grid one
// step away, under Customise.
/** The pod's roles as the chooser reads them: no custom one, no holder yet. */
const withRoles = () => {
  h.answers.set("grantRoles.list", []);
  h.answers.set("grantRoles.holders", {
    canManage: true,
    scope: "pod",
    roles: [],
  });
};

describe("/agents/[id]: connecting the person's Synap AI", () => {
  const unset = () => {
    answer();
    h.answers.set("synapAi.status", {
      connected: false,
      paused: false,
      keyId: KEY,
      agentUserId: h.id,
      grants: [],
    });
    h.answers.set("agentUsers.governance", { postures: { pod: null } });
    h.answers.set("governanceRules.podMode", { mode: "optimistic" });
    withRoles();
    h.tab = "may";
    return renderToStaticMarkup(<AgentPage />);
  };

  it("offers the roles with Normal pre-selected, Connect and Customise", () => {
    const html = unset();
    const page = text(html);
    expect(page).toContain("Choose what it may do");
    expect(page).toContain("Recommended");
    // The ONE checked choice is the AI default (never the first listed).
    const radios = [...html.matchAll(/<input[^>]*type="radio"[^>]*>/g)].map(
      (m) => m[0]
    );
    // The roles (never Full access), then how its writes land, a setting.
    expect(radios.map((r) => /value="([^"]+)"/.exec(r)?.[1])).toEqual([
      "agent-read-propose",
      "agent-read-suggest",
      "read-only-site",
      "pod-default",
      "create-with-undo",
      "ask-first",
    ]);
    const checked = radios.filter((r) => /\schecked(=|\s|>|\/)/.test(r));
    expect(checked).toHaveLength(2);
    expect(checked[0]).toContain('value="agent-read-propose"');
    expect(checked[1]).toContain('value="pod-default"');
    expect(page).toContain("Normal");
    expect(page).toContain("Checks with you");
    expect(page).toContain("Read & suggest");
    // Its product name, never the preset's old system name.
    expect(page).not.toContain("AI — read & propose");
    expect(page).not.toContain("Full access");
    // The grid never shows by default.
    expect(html).not.toContain('data-testid="key-editor"');
    expect(page).toMatch(/\bConnect\b/);
    expect(page).toContain("Customise");
    // Nothing to know or show yet: only Runs on and May do.
    expect(page).not.toMatch(/\bKnows\b|\bActivity\b/);
    // Its header says it is not connected, as the exception's word.
    expect(text(html.slice(0, html.indexOf("</header>")))).toContain(
      "Not connected"
    );
  });

  it("a connected Synap AI shows what it may do, never the picker", () => {
    answer();
    h.tab = "may";
    const page = text(renderToStaticMarkup(<AgentPage />));
    expect(page).not.toContain("Choose what it may do");
  });

  it("an ordinary agent never gets the picker (empty limits are full access, never unset)", () => {
    answer();
    h.id = OTHER;
    h.tab = "may";
    try {
      const page = text(renderToStaticMarkup(<AgentPage />));
      expect(page).not.toContain("Choose what it may do");
      expect(page).not.toContain("Not connected");
    } finally {
      h.id = "11111111-1111-4111-8111-111111111111";
    }
  });
});

describe("/agents/[id]: the four tabs", () => {
  it("draws Runs on · Knows · May do · Activity, Runs on first, with how it runs", () => {
    answer();
    const page = text(renderToStaticMarkup(<AgentPage />));
    const at = (s: string) => page.indexOf(s);
    expect(at("Runs on")).toBeGreaterThan(-1);
    expect(at("Runs on")).toBeLessThan(at("Knows"));
    expect(at("Knows")).toBeLessThan(at("May do"));
    expect(at("May do")).toBeLessThan(at("Activity"));
    // Synap AI is the pod's own: Managed by Synap.
    expect(page).toContain("Managed by Synap");
  });

  it("Runs on says the model in words for the pod's own AI, with the door to AI providers", () => {
    answer();
    h.answers.set("agentConfigs.modelOverrides", {
      spaces: [],
      people: [{ userId: ME, personName: "Ada", email: null, modelId: "m-1" }],
      agentChoices: [],
    });
    h.answers.set("aiProviders.selectable", [
      {
        id: "m-1",
        label: "Claude Sonnet 5.5",
        providerName: "Anthropic",
        isDefault: false,
      },
      {
        id: "m-2",
        label: "Claude Haiku 5.5",
        providerName: "Anthropic",
        isDefault: true,
      },
    ]);
    const html = renderToStaticMarkup(<AgentPage />);
    expect(text(html)).toContain("Claude Sonnet 5.5 · Anthropic");
    // Its own choice, so never "the pod's default".
    expect(text(html)).not.toContain("the pod’s default");
    expect(html).toContain('href="/intelligence"');
  });

  // Phase 2 (W5c #1847): what reaches THIS agent, from the pod's one read.
  const reach = (over: Record<string, unknown> = {}) => ({
    agent: {
      id: h.id,
      name: null,
      personUserId: ME,
      delivery: "turn",
      agentType: null,
    },
    workspaceId: null,
    personality: null,
    skills: [
      {
        id: "s-1",
        kind: "skill",
        name: "Deploy runbook",
        slug: "deploy",
        from: { kind: "pod" },
        fromPersonality: { slug: "developer", name: "Developer" },
        reaches: "when-it-fits",
      },
      {
        id: "s-3",
        kind: "skill",
        name: "Brand checklist",
        slug: "brand",
        from: { kind: "person", userId: ME },
        fromPersonality: null,
        reaches: "no",
        notBecause: "agent-type",
      },
    ],
    rules: [
      {
        id: "r-1",
        kind: "rule",
        name: "Never delete a client file",
        slug: "never-delete",
        from: { kind: "pod" },
        fromPersonality: null,
        reaches: "always",
        strength: "must",
      },
      {
        id: "r-2",
        kind: "rule",
        name: "Chase an unpaid invoice",
        slug: "chase",
        from: { kind: "pod" },
        fromPersonality: null,
        reaches: "always",
        blockedBy: "skill-off",
        factSkillId: "s-9",
      },
    ],
    hiddenPersonal: 0,
    unavailable: [],
    ...over,
  });

  it("Knows lists what reaches it: where from, how, a rule's strength, each a door", () => {
    answer();
    h.tab = "knows";
    h.answers.set("knowhow.agentReach", reach());
    const html = renderToStaticMarkup(<AgentPage />);
    const page = text(html);
    expect(page).toContain("Deploy runbook");
    expect(html).toContain('aria-label="When it fits"');
    expect(page).toContain("Everywhere");
    expect(html).toContain('href="/knowhow/personalities/developer"');
    // The exception is marked, the default is not: Must, never Guidance;
    // a rule that always reaches says nothing about it.
    expect(page).toContain("Must");
    expect(page).not.toContain("Guidance");
    expect(page).not.toContain("Always");
    expect(page).toContain("Not for this kind of agent");
    expect(page).toContain("Only me");
    expect(page).toContain("Its skill is off");
    expect(html).toContain('href="/knowhow"');
    // Rules' own page, wherever the console puts it (Know-how's, since W4).
    expect(html).toContain(`href="${navHref("rules")}"`);
  });

  it("an agent that connects by itself is told once when its rules are sent", () => {
    answer();
    h.tab = "knows";
    h.answers.set(
      "knowhow.agentReach",
      reach({
        agent: {
          id: h.id,
          name: null,
          personUserId: ME,
          delivery: "connects",
          agentType: null,
        },
        lastSentAt: new Date().toISOString(),
      })
    );
    const page = text(renderToStaticMarkup(<AgentPage />));
    expect(page.match(/Its rules are sent when it starts work/g)?.length).toBe(
      1
    );
    expect(page).toContain("Last sent");
  });

  it("a part the pod could not read is said, never folded into none", () => {
    answer();
    h.tab = "knows";
    h.answers.set(
      "knowhow.agentReach",
      reach({ skills: [], rules: [], unavailable: ["space-brief"] })
    );
    const page = text(renderToStaticMarkup(<AgentPage />));
    expect(page).toContain("something may be missing");
  });
});

// The role chip (lead decisions, 11 Dec 2026): ONE derivation, the pod's
// `grantRoles.holders`, through Permissions' helpers (lane W3); never a match
// made here.
describe("Agents: each row's role is the pod's answer, as a door", () => {
  const holders = (
    roles: Array<{
      roleId: string;
      match: "lineage" | "value";
      ids: string[];
      state?: "holds" | "customised" | "narrowed";
    }>,
    scope: "pod" | "mine" = "pod"
  ) => {
    answer();
    h.answers.set("grantRoles.list", []);
    h.answers.set("grantRoles.holders", {
      canManage: scope === "pod",
      scope,
      roles: roles.map((r) => ({
        roleId: r.roleId,
        stored: false,
        match: r.match,
        holders: r.ids.map((id) => ({
          kind: "agent",
          id,
          name: null,
          match: r.match,
          state: r.state ?? "holds",
        })),
      })),
    });
    return renderToStaticMarkup(<AgentsPage />);
  };

  // T2 "honest holders" (founder decision D1, 22 Dec 2026): an agent given
  // Normal and changed since reads "Normal · customised" on its chip, still
  // opening Normal's page; never "Custom". Reverting the state branches in
  // `heldRoleLabel` reads plain "Normal".
  it("an agent given Normal and changed since reads Normal · customised, opening Normal's page", () => {
    const html = holders([
      {
        roleId: AI_READ_PROPOSE_ROLE_ID,
        match: "lineage",
        ids: [OTHER],
        state: "customised",
      },
    ]);
    // Build worker's row (the last one). Synap AI's row above reads "Custom"
    // on purpose: this answer lists it in no role ("in no role: Custom").
    const page = text(html);
    const row = page.slice(page.indexOf("Build worker"));
    expect(row).toContain("Normal · customised");
    expect(row).not.toMatch(/\bCustom\b/);
    expect(html).toContain(
      `href="/permissions/roles/${AI_READ_PROPOSE_ROLE_ID}"`
    );
    expect(
      text(
        holders([
          {
            roleId: AI_READ_PROPOSE_ROLE_ID,
            match: "lineage",
            ids: [OTHER],
            state: "narrowed",
          },
        ])
      )
    ).toContain("Normal · narrowed");
  });

  // UX review r3 (13 Dec 2026, W3 d1fe3388): a built-in role held by value
  // reads as its plain name, as Permissions calls it.
  it("the same access as the AI preset reads Normal, opening Normal's page", () => {
    const html = holders([
      { roleId: AI_READ_PROPOSE_ROLE_ID, match: "value", ids: [OTHER] },
    ]);
    expect(text(html)).toContain("Normal");
    expect(text(html)).not.toContain("Same access as");
    expect(html).toContain(
      `href="/permissions/roles/${AI_READ_PROPOSE_ROLE_ID}"`
    );
  });

  it("an agent the pod says holds Full access reads it (empty limits are never unset)", () => {
    const html = holders([
      { roleId: "full-access", match: "value", ids: [OTHER] },
    ]);
    expect(text(html)).toContain("Full access");
    expect(text(html)).not.toContain("Same access as");
    expect(html).toContain('href="/permissions/roles/full-access"');
  });

  it("in no role: Custom; for a member's read, nothing; roles not read: nothing", () => {
    expect(text(holders([]))).toContain("Custom");
    expect(text(holders([], "mine"))).not.toContain("Custom");
    answer();
    const page = text(renderToStaticMarkup(<AgentsPage />));
    expect(page).not.toMatch(/\bCustom\b|\bNormal\b/);
  });
});

// Phase 2 (W5a #1848): personalities sit at the top of Knows, "Default ·
// Change" then "Can also be"; a row shows its default only when it has one.
describe("personalities: the agent's default and what it can also be", () => {
  const P = (slug: string, name: string) => ({
    id: `p-${slug}`,
    slug,
    name,
    icon: null,
    description: null,
    archived: false,
  });
  const withPersonalities = () => {
    answer();
    h.answers.set("personalities.forAgent", {
      agentUserId: h.id,
      defaultSlug: "developer",
      default: P("developer", "Developer"),
      available: [P("reviewer", "Reviewer")],
    });
    h.answers.set("personalities.list", {
      personalities: [
        P("developer", "Developer"),
        P("reviewer", "Reviewer"),
        P("cto", "CTO"),
      ],
    });
  };

  it("Knows leads with its default and the ones it can also be, each a door to Know-how", () => {
    withPersonalities();
    h.tab = "knows";
    const html = renderToStaticMarkup(<AgentPage />);
    const page = text(html);
    expect(page).toContain("Personality");
    expect(page.indexOf("Default")).toBeLessThan(page.indexOf("Can also be"));
    expect(html).toContain('href="/knowhow/personalities/developer"');
    expect(html).toContain('href="/knowhow/personalities/reviewer"');
    // Its person changes them: Change, Add (CTO is not held yet), remove.
    expect(page).toContain("Change");
    expect(page).toContain("Add");
    expect(html).toContain('aria-label="Stop taking on Reviewer"');
  });

  it("anyone but its person reads them, with no control", () => {
    withPersonalities();
    h.answers.set("users.me", { id: "99999999-9999-4999-8999-999999999999" });
    h.tab = "knows";
    const html = renderToStaticMarkup(<AgentPage />);
    expect(html).toContain('href="/knowhow/personalities/developer"');
    expect(html).not.toContain("Stop taking on Reviewer");
    expect(text(html)).not.toMatch(/\bChange\b/);
  });

  it("a default no longer found is shown as it is, never as none", () => {
    withPersonalities();
    h.answers.set("personalities.forAgent", {
      agentUserId: h.id,
      defaultSlug: "crm-worker",
      default: null,
      available: [],
    });
    h.tab = "knows";
    const page = text(renderToStaticMarkup(<AgentPage />));
    expect(page).toContain("CRM worker (no longer found)");
    expect(page).not.toContain("None");
  });

  it("a list row shows its default personality only when it has one", () => {
    withPersonalities();
    const rows = h.answers.get("agentUsers.list") as Array<
      Record<string, unknown>
    >;
    rows[1] = { ...rows[1], agentRole: "cto" };
    const html = renderToStaticMarkup(<AgentsPage />);
    expect(html).toContain('href="/knowhow/personalities/cto"');
    expect(html).not.toContain('href="/knowhow/personalities/reviewer"');
  });
});

// The independent UX review of 11 Dec 2026 (round 3): one mark per agent and
// per person, the Runs on face, Connect before Pause, and Knows' "from".
describe("Agents, review round 3", () => {
  it("the viewer's avatar reads their name's initials, 'You' is only the word beside it", () => {
    answer();
    const html = renderToStaticMarkup(<AgentsPage />);
    expect(text(html)).toContain("You");
    // "Ada Lovelace" → AL, never "YO" (the initials of the word "You").
    expect(html).toMatch(/>AL</);
    expect(html).not.toMatch(/>YO</);
  });

  it("each agent wears its one mark: the AI tile for Synap AI, initials for the rest, never a robot", () => {
    answer();
    const list = renderToStaticMarkup(<AgentsPage />);
    expect(list).toContain('data-agent-mark="ai"');
    // "Build worker" is no known service: its fixed initials.
    expect(list).toMatch(/data-agent-mark="initials"[^>]*>BW</);
    expect(list).not.toContain("lucide-bot");
    const page = renderToStaticMarkup(<AgentPage />);
    const head = page.slice(0, page.indexOf("</header>"));
    expect(head).toContain('data-agent-mark="ai"');
    expect(head).not.toContain("lucide-bot");
  });

  it("Runs on's face: no keys there, Disconnect in the ⋯ menu, never a red bar", () => {
    answer();
    h.id = OTHER;
    try {
      const html = renderToStaticMarkup(<AgentPage />);
      const head = html.slice(0, html.indexOf("</header>"));
      expect(head).toContain("data-agent-more");
      const body = html.slice(html.indexOf("</header>"));
      // Keys sit in Details (closed), never on the tab's face.
      const face = body.slice(0, body.indexOf("data-agent-details"));
      expect(text(face)).not.toMatch(/\bKeys\b|1 live/);
      expect(text(body)).not.toMatch(/\bActions\b/);
      expect(body).not.toMatch(/>\s*Disconnect\s*</);
    } finally {
      h.id = "11111111-1111-4111-8111-111111111111";
    }
  });

  // UX review r3 (13 Dec 2026): ONE Connect, the role choice's own on May
  // do; the header offers neither a second Connect nor Pause.
  it("a Synap AI not connected yet offers Connect once, never in its header, never Pause", () => {
    answer();
    h.answers.set("synapAi.status", {
      connected: false,
      paused: false,
      keyId: KEY,
      agentUserId: h.id,
      grants: [],
    });
    // The chooser reads how its writes land and the roles before Connect.
    h.answers.set("agentUsers.governance", { postures: { pod: null } });
    withRoles();
    const html = renderToStaticMarkup(<AgentPage />);
    const head = text(html.slice(0, html.indexOf("</header>")));
    expect(head).not.toMatch(/\bConnect\b/);
    expect(head).not.toMatch(/\bPause\b/);
    const body = text(html.slice(html.indexOf("</header>")));
    expect(body.match(/\bConnect\b/g)?.length).toBe(1);
  });

  it("Knows names a space's own skill by its space, never Everywhere", () => {
    answer();
    h.tab = "knows";
    h.answers.set("workspaces.list", [{ id: "w-sillage", name: "Sillage" }]);
    h.answers.set("knowhow.agentReach", {
      agent: {
        id: h.id,
        name: null,
        personUserId: ME,
        delivery: "turn",
        agentType: null,
      },
      workspaceId: "w-sillage",
      personality: null,
      skills: [
        {
          id: "s-6",
          kind: "skill",
          name: "Client tone",
          slug: "client-tone",
          from: { kind: "space", workspaceId: "w-sillage" },
          fromPersonality: null,
          reaches: "always",
        },
      ],
      rules: [],
      hiddenPersonal: 0,
      unavailable: [],
    });
    const html = renderToStaticMarkup(<AgentPage />);
    // The row is Know-how's own skill row; its place is its secondary line.
    const row = html.slice(html.indexOf('data-row-id="s-6"'));
    expect(row.slice(0, 2000)).toMatch(/Sillage/);
    expect(text(row.slice(0, 2000))).not.toMatch(/Everywhere/);
    expect(text(html)).not.toContain("Everywhere");
  });

  it("the default personality says when it is worn: in chat for a Synap AI, by a playbook step otherwise", () => {
    answer();
    h.tab = "knows";
    h.answers.set("personalities.forAgent", {
      agentUserId: h.id,
      defaultSlug: null,
      default: null,
      available: [],
    });
    // When the default is worn follows how the agent gets its know-how.
    h.answers.set("knowhow.agentReach", {
      agent: {
        id: h.id,
        name: null,
        personUserId: ME,
        delivery: "turn",
        agentType: null,
      },
      workspaceId: null,
      personality: null,
      skills: [],
      rules: [],
      hiddenPersonal: 0,
      unavailable: [],
    });
    expect(text(renderToStaticMarkup(<AgentPage />))).toContain(
      "Used in chat unless a space or channel sets one"
    );
    h.id = OTHER;
    try {
      expect(text(renderToStaticMarkup(<AgentPage />))).toContain(
        "Used when a playbook step asks for it"
      );
    } finally {
      h.id = "11111111-1111-4111-8111-111111111111";
    }
  });
});
