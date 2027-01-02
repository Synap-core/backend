/**
 * A capability's page when its ACCESS to the service is off (a member tool row
 * the run gate refuses, `card.toolsOff`): the REAL `CapabilityObject` against a
 * tRPC stub answering the container, the catalog card and its composition.
 *
 * Founder dogfood 2026-10-30: Hetzner Cloud read "6 of 6 on" while its
 * `hetzner_cloud` tool row was off, every run was refused, and no screen
 * offered to turn it on. Pinned here: the mark says so, the page names the
 * access, and its switch reaches `tools.setApproved` with that row's id.
 */
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const CAP = "11111111-1111-4111-8111-111111111111";
const TOOL = "d26aa29b-45f0-494b-9ebf-388da2bb9528";

const h = vi.hoisted(() => ({
  card: null as unknown,
  /** `capabilities.containers.get`'s answer; null = Hetzner, not an add-on. */
  container: null as unknown,
  approveCalls: [] as unknown[],
  switches: new Map<string, (on: boolean) => void>(),
  /** `governanceRules.listAll`'s rows; `rulesFailed` = the read failed. */
  rules: [] as unknown[],
  rulesFailed: false,
  /** `connectors.*` (the web connect, lane A3). */
  connectors: {
    providers: undefined as unknown,
    sessionCalls: [] as unknown[],
    disconnectCalls: [] as unknown[],
    connectionsFor: undefined as unknown,
  },
}));

vi.mock("../../../../lib/trpc", async () => {
  const query = (data: () => unknown) => ({
    useQuery: () => ({
      data: data(),
      isLoading: false,
      isSuccess: true,
      isError: false,
      error: null,
      refetch: () => undefined,
    }),
  });
  return {
    trpc: {
      presence: (
        await import("../../presence/__tests__/trpc-double")
      ).presenceTrpcDouble(),
      useUtils: () => ({}),
      connectors: (
        await import("../../connect/__tests__/trpc-double")
      ).connectorsTrpcDouble(h.connectors),
      preferences: (
        await import("../../connect/__tests__/trpc-double")
      ).codeHostTrpcDouble(
        (
          await import("../../connect/__tests__/trpc-double")
        ).codeHostDoubleState()
      ),
      capabilities: {
        containers: {
          get: query(
            () =>
              h.container ?? {
                capability: {
                  id: CAP,
                  name: "Hetzner Cloud",
                  workspaceId: null,
                },
                extends: null,
                addOns: [],
              }
          ),
        },
        catalog: query(() => [h.card]),
        compositions: query(() => [
          {
            id: CAP,
            name: "Hetzner Cloud",
            description: null,
            members: [],
            health: { status: "unknown", failedRuns: 0, stuckRuns: 0 },
            gaps: [],
          },
        ]),
        setToolEnabled: {
          useMutation: () => ({ mutate: vi.fn(), isPending: false }),
        },
        // "Turn all on", reached through the presence door (`useEnableMany`).
        enableMany: {
          useMutation: () => ({ mutate: vi.fn(), isPending: false }),
        },
      },
      tools: {
        setApproved: {
          // Reached through the presence door (`useSetToolApproved`).
          useMutation: () => ({
            mutate: (input: unknown) => h.approveCalls.push(input),
            mutateAsync: async (input: unknown) => h.approveCalls.push(input),
            isPending: false,
          }),
        },
      },
      governanceRules: {
        // The approval rows (lane W3): the page reads its tool's rows here.
        listAll: {
          useQuery: () =>
            h.rulesFailed
              ? {
                  data: undefined,
                  isLoading: false,
                  isSuccess: false,
                  isError: true,
                  error: {
                    message: "boom",
                    data: { code: "INTERNAL_SERVER_ERROR" },
                  },
                  refetch: () => undefined,
                }
              : {
                  data: { rules: h.rules },
                  isLoading: false,
                  isSuccess: true,
                  isError: false,
                  error: null,
                  refetch: () => undefined,
                },
        },
        create: {
          useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
        },
        revoke: {
          useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
        },
        // Whether each action may run on its own (a public post never may).
        actionModes: {
          useQuery: (input: { actions: string[] }) => ({
            data: {
              modes: input.actions.map((action) => ({
                action,
                mode: "ask",
                ruleId: null,
                mayRunOnItsOwn: true,
              })),
            },
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
          }),
        },
        setActionMode: {
          useMutation: () => ({ mutate: vi.fn(), isPending: false }),
        },
      },
      workspaces: { list: query(() => []) },
    },
  };
});

/* Record each switch's handler under its accessible name, render the real one. */
vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Switch = (props: Record<string, unknown>) => {
    const name = props["aria-label"];
    if (typeof name === "string" && typeof props.onValueChange === "function")
      h.switches.set(name, props.onValueChange as (on: boolean) => void);
    return createElement(real.Switch, props as never);
  };
  return { ...real, Switch };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  // The connected account row returns here from Add a source.
  usePathname: () => "/objects/capability/cap-1",
}));
vi.mock("../../../../lib/exit-link", () => ({
  ExitLink: ({ label }: { label: string }) => <span>{label}</span>,
}));
vi.mock("../use-reauth", () => ({ useReauthOnUnauthorized: () => undefined }));
vi.mock("./tool-runs", () => ({ ToolRuns: () => null }));
// The body's renderer resolution is tested on its own (`engine-pages.test.tsx`):
// here no cell answers, so the page's own body draws.
vi.mock("../content/rendered-object", () => ({
  RenderedObject: (p: { fallback: unknown }) =>
    typeof p.fallback === "function"
      ? (p.fallback as (c: { notInstalled: boolean }) => unknown)({
          notInstalled: false,
        })
      : p.fallback,
}));

import { ObjectPage } from "../object-page";
import { CapabilityObject } from "./capability-object";
import { addOnParentHref } from "../../../(admin)/tools/_lib/tools-model";
import type { ToolOff } from "../../../(admin)/tools/_lib/installed-model";
import type { ObjectFrame } from "./object-frame";

const FRAME: ObjectFrame = {
  loading: (label) => <p>{label}</p>,
  failure: ({ failure }) => <p>{failure.title}</p>,
  object: (props) => <ObjectPage {...props} />,
};

const verb = (verbId: string) => ({
  verbId,
  skillId: `skill-${verbId}`,
  label: verbId,
  description: null,
  type: "action" as const,
  enabled: true,
});

/** The catalog card the pod sends: every action on; `toolsOff` as given. */
function hetzner(toolsOff?: ToolOff[]) {
  return {
    id: CAP,
    key: CAP,
    name: "Hetzner Cloud",
    source: "installed",
    status: "ready",
    verbs: [verb("hcloud_create_server"), verb("hcloud_list_servers")],
    anatomy: { tools: ["hetzner_cloud"], skills: [] },
    installParams: [],
    ...(toolsOff ? { toolsOff } : {}),
    nextAction: toolsOff
      ? {
          kind: "enable",
          hint: "Its access to the service is off, so none of its actions can run. Turn it on to use it.",
        }
      : { kind: "run", hint: "Run one of its actions." },
  };
}

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

const render = (viewerIsPodAdmin = true) =>
  renderToStaticMarkup(
    <CapabilityObject
      id={CAP}
      frame={FRAME}
      viewerIsPodAdmin={viewerIsPodAdmin}
    />
  );

beforeEach(() => {
  h.approveCalls.length = 0;
  h.switches.clear();
  h.container = null;
  h.rules = [];
  h.rulesFailed = false;
  h.connectors.providers = undefined;
  h.connectors.sessionCalls.length = 0;
  h.connectors.connectionsFor = undefined;
});

describe("a capability whose access to the service is off", () => {
  it("is marked 'Access off', never 'On', though every action is on", () => {
    h.card = hetzner([{ id: TOOL, name: "hetzner_cloud" }]);
    const page = text(render());
    expect(page).toContain("Access off");
    expect(page).toContain("Access to Hetzner cloud");
    expect(page).toContain("every run is refused");
  });

  it("its switch turns the access on: tools.setApproved with that row's id and what the page showed", async () => {
    h.card = hetzner([{ id: TOOL, name: "hetzner_cloud", digest: "shown" }]);
    render();
    const turnOn = h.switches.get("Turn on access to Hetzner cloud");
    expect(turnOn, "the access switch was rendered").toBeTypeOf("function");
    turnOn!(true);
    await vi.waitFor(() =>
      expect(h.approveCalls).toEqual([
        { id: TOOL, approved: true, digest: "shown" },
      ])
    );
  });

  it("someone who cannot change it reads who can, and gets no switch", () => {
    h.card = hetzner([{ id: TOOL, name: "hetzner_cloud" }]);
    const page = text(render(false));
    expect(page).toContain("A pod admin turns it on.");
    expect(h.switches.has("Turn on access to Hetzner cloud")).toBe(false);
  });

  it("a tool that uses a shared key: its host is read, and a pod admin turns it on", () => {
    h.card = hetzner([
      {
        id: TOOL,
        name: "hetzner_cloud",
        sharedKey: true,
        hosts: ["api.example.com"],
      },
    ]);
    const page = text(render());
    expect(page).toContain("needs a pod admin’s check");
    expect(page).toContain("Sends its key to api.example.com.");
    expect(h.switches.has("Turn on access to Hetzner cloud")).toBe(true);
    h.switches.clear();
    render(false);
    expect(h.switches.has("Turn on access to Hetzner cloud")).toBe(false);
  });

  it("access on: no access section and no 'Access off' mark", () => {
    h.card = hetzner();
    const html = render();
    expect(html).not.toContain("data-capability-access");
    expect(text(html)).not.toContain("Access off");
  });
});

describe("a capability whose webhook deliveries are kept, not used", () => {
  const page = (webhook: unknown, toolsOff?: Array<Record<string, string>>) => {
    h.card = hetzner(toolsOff as never);
    h.container = {
      capability: { id: CAP, name: "Hetzner Cloud", workspaceId: null },
      extends: null,
      addOns: [],
      webhook,
    };
    return text(render());
  };
  const LINE =
    "Deliveries are being kept, not used, because Ada no longer has access. This tool has to be connected again before they can be used.";

  it("says so and what to do, in place of the next step", () => {
    const said = page({ connectedBy: "Ada", yours: false, held: "away" });
    expect(said).toContain(LINE);
    expect(said).not.toContain("Run one of its actions.");
    expect(page({ connectedBy: null, yours: false, held: "away" })).toContain(
      "because the person who connected it no longer has access"
    );
  });

  it("keeps the step that also blocks it", () => {
    const said = page({ connectedBy: "Ada", yours: false, held: "away" }, [
      { id: TOOL, name: "hetzner_cloud" },
    ]);
    expect(said).toContain("Its access to the service is off");
    expect(said).toContain(LINE);
  });

  it("says that it cannot receive while its signing secret is missing", () => {
    const said = page({
      connectedBy: "Ada",
      yours: true,
      held: null,
      secretMissing: true,
    });
    expect(said).toContain("its signing secret is missing");
    expect(said).not.toContain("Run one of its actions.");
  });

  it("nothing kept: the next step alone", () => {
    for (const webhook of [
      null,
      { connectedBy: "Ada", yours: false, held: null, secretMissing: false },
    ]) {
      const said = page(webhook);
      expect(said).toContain("Run one of its actions.");
      expect(said).not.toContain("Deliveries are being kept");
    }
  });
});

/* ── Add-ons (founder decision D6) ─────────────────────────────────────── */

const BASE = "22222222-2222-4222-8222-222222222222";
const ADDON = "33333333-3333-4333-8333-333333333333";

describe("a base tool with add-ons", () => {
  it("shows them in their own Add-ons card, each a door to its own page", () => {
    h.card = hetzner();
    h.container = {
      capability: { id: CAP, name: "Hetzner Cloud", workspaceId: null },
      extends: null,
      addOns: [
        {
          id: ADDON,
          name: "Snapshots",
          description: "Schedule server snapshots",
          workspaceId: null,
        },
      ],
    };
    const html = render();
    expect(html).toContain("data-addons");
    const page = text(html);
    expect(page).toContain("Add-ons");
    expect(page).toContain("Snapshots");
    expect(page).toContain("Schedule server snapshots");
    expect(page).toContain("runs through Hetzner Cloud’s access");
  });

  it("a tool with no add-on draws no Add-ons card", () => {
    h.card = hetzner();
    const html = render();
    // No description on the row: the header keeps the pod's sentence alone.
    expect(html).not.toContain("data-capability-description");
    expect(html).not.toContain("data-addons");
    expect(text(html)).not.toContain("Add-on of");
  });
});

describe("an add-on's page", () => {
  it("names its parent tool, linked to the parent's page", () => {
    h.card = hetzner();
    h.container = {
      capability: {
        id: CAP,
        name: "Hetzner Cloud",
        description: "Enriches one person from a public LinkedIn profile link.",
        workspaceId: null,
      },
      extends: { id: BASE, name: "Apify" },
      addOns: [],
    };
    const html = render();
    // Its own page says what it does, not only its parent's card.
    expect(html).toContain("data-capability-description");
    expect(text(html)).toContain(
      "Enriches one person from a public LinkedIn profile link."
    );
    expect(html).toContain(`href="${addOnParentHref(BASE)}"`);
    expect(addOnParentHref(BASE)).toContain(BASE);
    const page = text(html);
    expect(page).toContain("Add-on of");
    expect(page).toContain("Apify");
    expect(page).toContain("It runs through Apify’s access");
    expect(html).not.toContain("data-addons");
  });
});

/* ── "When an AI uses it": the approval rows (lane W3) ─────────────────── */

const AGENT = "44444444-4444-4444-8444-444444444444";
let seq = 0;
const rule = (over: Record<string, unknown>) => ({
  id: `rule-${++seq}`,
  principalKind: "any",
  agentUserId: null,
  agentLabel: null,
  principalClass: null,
  scopeKind: "pod",
  workspaceId: null,
  targetKind: "capability",
  targetPattern: CAP,
  targetProfile: null,
  verdict: "auto",
  sourceProposalId: null,
  createdBy: "user:founder",
  ...over,
});

describe("a tool's page reads the approval rows", () => {
  it("names each action in words, never its raw id (finding 47ff4216)", () => {
    h.card = hetzner();
    const html = render();
    const page = text(html);
    // The catalog labels the action with its id; the page says it in words.
    expect(page).not.toMatch(/>\s*hcloud_create_server\s*</);
    expect(html).not.toMatch(/>hcloud_create_server</);
    expect(page).toContain("Hcloud create server");
  });

  it("no row: every AI asks first, by default, on the tool and each action", () => {
    h.card = hetzner();
    const html = render();
    expect(html).toContain(
      'data-everyone-mode="ask" data-everyone-from="default"'
    );
    expect(html).not.toContain('data-everyone-mode="auto"');
  });

  it("everyone × the whole tool → auto: the top control says so and each action follows it", () => {
    h.card = hetzner();
    h.rules = [rule({ targetPattern: CAP, verdict: "auto" })];
    const html = render();
    expect(html).toContain(
      'data-everyone-mode="auto" data-everyone-from="tool"'
    );
    // Never the old lie: an action with no row of its own is NOT "asks first".
    expect(html).not.toContain('data-everyone-from="default"');
    expect(text(html)).toContain("Same as the tool");
    expect(text(html)).toContain("It follows the whole tool: goes ahead.");
  });

  it("a row on one action outranks the tool's row", () => {
    h.card = hetzner();
    h.rules = [
      rule({ targetPattern: CAP, verdict: "auto" }),
      rule({ targetPattern: "hcloud_create_server", verdict: "deny" }),
    ];
    const html = render();
    expect(html).toContain(
      'data-everyone-mode="never" data-everyone-from="action"'
    );
  });

  it("an agent's exception is listed under its action, a door to the agent with Take back", () => {
    h.card = hetzner();
    h.rules = [
      rule({
        principalKind: "agent",
        agentUserId: AGENT,
        agentLabel: "Scout",
        targetPattern: "hcloud_list_servers",
        verdict: "auto",
      }),
    ];
    const html = render();
    expect(html).toContain("data-approval-exceptions");
    expect(html).toContain(`href="/agents/${AGENT}"`);
    expect(text(html)).toContain("Take back");
    // On a tool's page the line is titled by WHO it is for; the action
    // (narrower than the tool) leads the second line, never the tool's name.
    const line = html.slice(html.indexOf("data-approval-exceptions"));
    expect(text(line)).toMatch(/Scout Hcloud list servers · Pod-wide · From:/);
    expect(text(line)).not.toContain("(Hetzner Cloud)");
    // Never a stray separator: no "· ·", no line that starts with "·".
    expect(text(line)).not.toMatch(/·\s*·/);
    // The exception is not every AI's mode.
    expect(html).not.toContain('data-everyone-mode="auto"');
  });

  it("a member reads the rows without doors or a way back", () => {
    h.card = hetzner();
    h.rules = [
      rule({
        principalKind: "agent",
        agentUserId: AGENT,
        agentLabel: "Scout",
        targetPattern: CAP,
      }),
    ];
    const html = render(false);
    expect(html).toContain("data-approval-exceptions");
    // A whole-tool row has no action: its second line starts with where.
    const line = text(html.slice(html.indexOf("data-approval-exceptions")));
    expect(line).toMatch(/Scout Pod-wide · From:/);
    expect(line).not.toMatch(/Scout · /);
    expect(html).not.toContain(`href="/agents/${AGENT}"`);
    expect(text(html)).not.toContain("Take back");
    expect(text(html)).toContain("A pod admin sets how it runs for every AI.");
  });

  it("a failed read says so with a retry, never 'asks first'", () => {
    h.card = hetzner();
    h.rulesFailed = true;
    const html = render();
    expect(html).toContain("data-approvals-failed");
    const page = text(html);
    expect(page).toContain("Its approvals couldn’t be read.");
    expect(page).toContain("Try again");
    expect(html).not.toContain("data-everyone-mode");
  });
});

/* ── Its provider account, connected on the web (lane A3) ───────────────── */

/** A Google capability whose account is not connected (or expired). */
function needsGoogle(state: "missing" | "expired" = "missing") {
  return {
    ...hetzner(),
    name: "Google Calendar",
    status: "needs_connection",
    connection: {
      required: true,
      kind: "provider",
      provider: "google",
      state,
    },
    nextAction: {
      kind: "connect",
      hint: 'Connect google (OAuth) to enable "Google Calendar".',
      url: "https://pod.example/open/capability/x",
      opensIn: "web",
    },
  };
}

const googleRow = (over: Record<string, unknown> = {}) => ({
  configured: true,
  nangoStatus: "ok",
  tier: "local",
  connectorLimit: -1,
  providers: [
    {
      id: "google",
      provider: "google",
      displayName: "Google",
      connected: false,
      ...over,
    },
  ],
});

describe("a capability whose provider account is not connected", () => {
  it("connects on the web: Connect Google is the header's primary, never 'Connect in app'", () => {
    h.card = needsGoogle();
    h.connectors.providers = googleRow();
    const html = render();
    expect(html).toContain('data-provider-connect="not_connected"');
    expect(html).toContain('data-connect-provider="google"');
    const page = text(html);
    expect(page).toContain("Connect Google");
    expect(page).not.toContain("Connect in app");
    // The one primary: drawn once, in the header (the section omits it).
    expect(html.split('data-connect-provider="google"').length - 1).toBe(1);
  });

  it("no broker on this pod: says so plainly, no Connect", () => {
    h.card = needsGoogle();
    h.connectors.providers = {
      ...googleRow(),
      configured: false,
      providers: [],
    };
    const html = render();
    expect(html).toContain('data-provider-connect="no_broker"');
    expect(text(html)).toContain("Accounts can’t be connected here yet.");
    expect(html).not.toContain("data-connect-provider");
  });

  it("expired: Reconnect Google in the header", () => {
    h.card = needsGoogle("expired");
    h.connectors.providers = googleRow({
      connected: true,
      connectionId: "conn-1",
    });
    const html = render();
    expect(html).toContain('data-provider-connect="reconnect"');
    expect(text(html)).toContain("Reconnect Google");
  });

  it("a credential that is not a provider account offers no connect act and no door to another app", () => {
    h.card = {
      ...needsGoogle(),
      connection: { required: true, kind: "vault", state: "missing" },
      nextAction: {
        kind: "connect",
        hint: 'Connect the credential for "Google Calendar".',
      },
    };
    const html = render();
    expect(html).not.toContain("data-provider-connect");
    expect(text(html)).not.toContain("Connect in app");
    expect(html).not.toContain("synap://");
  });

  it("connected: the accounts are a row of doors, one per account, then Add another (no Disconnect here)", () => {
    h.card = {
      ...needsGoogle(),
      status: "ready",
      connection: {
        required: true,
        kind: "provider",
        provider: "google",
        state: "connected",
      },
      nextAction: null,
    };
    h.connectors.providers = googleRow({
      connected: true,
      connectionId: "conn-1",
    });
    h.connectors.connectionsFor = {
      service: { key: "google", name: "Google" },
      connections: [
        {
          id: "conn-1",
          provider: "google",
          kind: "account",
          name: "Google",
          account: "me@x.test",
          state: "live",
        },
        {
          id: "conn-2",
          provider: "google",
          kind: "account",
          name: "Google",
          account: "work@x.test",
          state: "live",
        },
      ],
      unavailable: [],
    };
    const html = render();
    expect(html).toContain("data-connection-row-section");
    expect(html).toContain('href="/sources/conn-1"');
    expect(html).toContain('href="/sources/conn-2"');
    expect(html).toContain("data-connection-add");
    expect(html).not.toContain('data-provider-connect="connected"');
    expect(text(html)).not.toContain("Disconnect");
  });

  it("a capability that needs no provider account draws no Account section", () => {
    h.card = hetzner();
    const html = render();
    expect(html).not.toContain("data-provider-connect");
  });
});
