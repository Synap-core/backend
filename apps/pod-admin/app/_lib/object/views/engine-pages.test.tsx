/**
 * The engine pages as drawn (UI review of the live pod, 8 Dec 2026): the REAL
 * `ProcessObject`, `AutomationObject` and `RunObject` against a tRPC stub,
 * their bodies' renderer resolution standing in as the page's own content.
 *
 *   - a playbook's needs that nothing installed can fill fold into ONE line
 *     with its door, never a column of identical "No provider yet" rows; the
 *     rest of the list is capped with "Show all"
 *   - a tool or command a playbook needs reads in a person's words, never
 *     "Gh pr view json state,merged at"
 *   - the chip says the state alone: no "At least one execution is
 *     currently in progress." under a Running chip
 *   - a content hash is never shown as the template's version
 *   - every engine page's header holds its act and no door to another app
 *   - an automation's page names it "Automation" (the vocabulary), never "Rule"
 *   - a run opens the rule it is a run of, and says its skipped steps
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import { ruleWhenWords } from "@synap-core/types/automations";
import type { ProcessNeed, ProcessRead } from "@synap-core/types/processes";

const PLAYBOOK = "11111111-1111-4111-8111-111111111111";
const RULE = "22222222-2222-4222-8222-222222222222";
const RUN = "33333333-3333-4333-8333-333333333333";
const SPACE = "44444444-4444-4444-8444-444444444444";

const h = vi.hoisted(() => ({
  process: undefined as unknown,
  rule: undefined as unknown,
  run: undefined as unknown,
  /** What each `RenderedObject` was asked: whether the host shows the step. */
  hostSelects: [] as unknown[],
  /** Every `playbooks.get` asked, with whether it was enabled. */
  playbookGets: [] as boolean[],
  /** The page's query string (`?tab=map` opens an automation's Map). */
  search: "",
}));

vi.mock("../../../../lib/trpc", () => {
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
  const mutation = {
    useMutation: () => ({
      mutate: vi.fn(),
      mutateAsync: vi.fn(),
      isPending: false,
      error: null,
    }),
  };
  return {
    trpc: {
      useUtils: () => ({}),
      playbooks: {
        process: query(() => h.process),
        get: {
          useQuery: (_input: unknown, opts: { enabled: boolean }) => {
            h.playbookGets.push(opts.enabled);
            return { data: undefined, isError: false };
          },
        },
        archive: mutation,
        update: mutation,
      },
      workspaces: {
        list: query(() => [{ id: SPACE, name: "Builder" }]),
        adminListAll: query(() => []),
      },
      // The space has no provider to choose for any of the needs.
      needs: {
        forWorkspace: query(() => ({ coverage: { needs: [] } })),
        bind: mutation,
      },
      automations: {
        get: query(() => h.rule),
        listRuns: query(() => ({ runs: [] })),
        pause: mutation,
        activate: mutation,
        trigger: mutation,
      },
      runs: { get: query(() => h.run), stopBox: mutation },
      users: { me: query(() => ({ id: "me" })) },
      profiles: { getEffectiveRenderers: query(() => null) },
      renderers: { status: query(() => null) },
      playbookRuns: { cancelRun: mutation },
      diagnose: { resolveOpen: query(() => undefined) },
    },
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(h.search),
}));
vi.mock("../../../../lib/exit-link", () => ({
  ExitLink: ({ label }: { label: string }) => <span data-exit="">{label}</span>,
}));
vi.mock("../use-reauth", () => ({ useReauthOnUnauthorized: () => undefined }));
// The bodies' renderer resolution is tested on its own: no cell answers here,
// so each page's own body draws.
vi.mock("../content/rendered-object", () => ({
  RenderedObject: (p: { fallback: unknown; hostSelects?: boolean }) =>
    h.hostSelects.push(p.hostSelects) && typeof p.fallback === "function"
      ? (p.fallback as (c: { notInstalled: boolean }) => unknown)({
          notInstalled: false,
        })
      : p.fallback,
}));

import { ObjectPage } from "../object-page";
import type { ObjectFrame } from "./object-frame";
import { NEEDS_PREVIEW, ProcessObject, splitNeeds } from "./process-object";
import { AutomationObject } from "./automation-object";
import { RunObject, runStepsWords } from "./run-object";

const FRAME: ObjectFrame = {
  loading: (label) => <p>{label}</p>,
  failure: ({ failure }) => <p>{failure.title}</p>,
  object: (props) => <ObjectPage {...props} />,
};

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
/** The header's markup alone. */
const headerOf = (html: string) =>
  html.slice(html.indexOf("<header"), html.indexOf("</header>"));

const need = (slug: string, over: Partial<ProcessNeed> = {}): ProcessNeed => ({
  slug,
  kind: "capability",
  source: "tools",
  state: "empty",
  providers: [],
  steps: [],
  label: null,
  ...over,
});

/** 18 tools nobody provides, as "Ship a change" named them on the live pod. */
const UNFILLED = [
  "synap_ask",
  "synap_update_session",
  "synap_evaluate_session",
  "synap_post_message",
  "synap_request_deploy_approval",
  "synap_complete_session",
  "devbox_status",
  "devbox_queue",
  "devbox_wait",
  "devbox_result",
  "devbox_cancel",
  "pnpm preflight",
  "gh pr create --draft",
  "gh pr ready",
  "gh pr checks --required",
  "gh run view --log-failed",
  "gh pr view --json state,mergedAt",
  "Agent(separate read-only reviewer)",
].map((slug) => need(slug));

function processRead(over: Partial<ProcessRead> = {}): ProcessRead {
  return {
    playbook: {
      id: PLAYBOOK,
      name: "Ship a change",
      description: "Take a shaped change from branch to merge.",
      workspaceId: SPACE,
      status: "active",
      version: 13,
      executor: "is-agent",
      runner: null,
      scope: "session",
      subjectProfileSlug: null,
      preApprovedVersion: null,
      installedFrom: {
        packageSlug: "builder-workspace",
        packageVersion: "h-2e3745863e84",
        installedAt: null,
      },
      updateAvailable: null,
    },
    when: { automations: [], workers: [], manualStart: false },
    steps: [],
    checks: { criteria: [], gates: [] },
    moves: null,
    needs: UNFILLED,
    skills: [],
    runs: {
      counts: {
        open: 68,
        needsYou: 17,
        doneThisWeek: 15,
        failedThisWeek: 0,
        total: 100,
      },
      recent: [],
    },
    health: { state: "running", reason: "running", runId: null },
    unavailable: [],
    ...over,
  };
}

const renderProcess = () =>
  renderToStaticMarkup(
    <ProcessObject id={PLAYBOOK} frame={FRAME} viewerIsPodAdmin={false} />
  );

beforeEach(() => {
  setAmbientCatalogLocale("en");
  h.hostSelects = [];
  h.playbookGets = [];
  h.search = "";
  h.process = processRead();
  h.rule = {
    id: RULE,
    name: "A pull request names its change's session",
    description: null,
    status: "active",
    triggerType: "event",
    triggerConfig: null,
    workspaceId: SPACE,
    lastRunAt: null,
    nextRunAt: null,
    runCount: 12931,
    failureCount: 0,
  };
  h.run = {
    run: {
      id: RUN,
      flowType: "automation",
      flowId: RULE,
      flowName: "A pull request names its change's session",
      status: "completed",
      startedAt: new Date("2026-12-08T14:21:00Z"),
      completedAt: new Date("2026-12-08T14:21:01Z"),
      triggeredBy: "me",
      stepsCompleted: 1,
      stepsFailed: 0,
      stopReason: null,
      error: null,
      summary: null,
      channelId: null,
      workspaceId: SPACE,
    },
    activity: [
      {
        id: "a1",
        at: null,
        kind: "step",
        status: "completed",
        label: "It names one session",
        hint: null,
        detail: null,
      },
      ...[2, 3, 4, 5, 6].map((n) => ({
        id: `a${n}`,
        at: null,
        kind: "step",
        status: "skipped",
        label: `Step ${n}`,
        hint: null,
        detail: null,
      })),
    ],
    boxRun: null,
  };
});

describe("a playbook's needs", () => {
  it("fold the needs nothing can fill into ONE line with its door", () => {
    const page = text(renderProcess());
    expect(page).toContain("18 have no provider yet");
    expect(page).toContain("Find one");
    // Folded: none of the 18 rows, and no column of identical chips.
    expect(page).not.toContain("Devbox queue");
    expect(page).not.toContain("No provider yet");
  });

  it("the line is a disclosure, closed at rest, and its door is the Marketplace", () => {
    const html = renderProcess();
    const line = html.slice(html.indexOf("data-needs-unfilled"));
    expect(line).toContain('aria-expanded="false"');
    expect(line).toContain('href="/marketplace"');
  });

  it("caps the rows a person can act on, with Show all", () => {
    const filled = Array.from({ length: NEEDS_PREVIEW + 3 }, (_, i) =>
      need(`provider_${i}`, {
        state: "filled",
        providers: [
          {
            capabilityId: `c${i}`,
            capabilityName: `Provider ${i}`,
            verbId: null,
          },
        ],
      })
    );
    h.process = processRead({ needs: filled });
    const page = text(renderProcess());
    expect(page).toContain(`Provider ${NEEDS_PREVIEW - 1}`);
    expect(page).not.toContain(`Provider ${NEEDS_PREVIEW}`);
    expect(page).toContain(`Show all ${NEEDS_PREVIEW + 3}`);
    expect(page).not.toContain("have no provider yet");
  });

  it("folds nothing before the space's answer is in", () => {
    const { open, unfilled } = splitNeeds(UNFILLED, null, false);
    expect(unfilled).toEqual([]);
    expect(open).toHaveLength(18);
    expect(splitNeeds(UNFILLED, null, true).unfilled).toHaveLength(18);
  });
});

describe("a playbook's header", () => {
  it("says Running once, as a chip, with no sentence repeating it", () => {
    const page = text(headerOf(renderProcess()));
    expect(page).toContain("Running");
    expect(page).not.toContain("currently in progress");
  });

  it("never shows a content hash as the template's version", () => {
    const page = text(renderProcess());
    expect(page).toContain("Builder workspace");
    expect(page).not.toContain("h-2e3745863e84");
  });

  it("holds its act, and no door to another app", () => {
    const header = text(headerOf(renderProcess()));
    expect(header.indexOf("Pause")).toBeGreaterThan(-1);
    expect(header).not.toContain("Open in app");
  });
});

describe("the step panel is the console page's alone", () => {
  // `stepPanel` is what `/processes/[id]` and `/automations/[id]` pass. Any
  // other place (the receiver card, the beside panel) has no room for a
  // side: its frame is never asked for a selection, and it draws no shell.
  it("a process page with it asks the flow for the selected step, under the panel's shell", () => {
    const page = renderToStaticMarkup(
      <ProcessObject
        id={PLAYBOOK}
        frame={FRAME}
        viewerIsPodAdmin={false}
        stepPanel
      />
    );
    expect(h.hostSelects).toEqual([true]);
    expect(page).toContain("data-step-panel-page");
    // No step selected: no side, and what a step makes is not read.
    expect(page).not.toContain("<aside");
    expect(h.playbookGets).toEqual([false]);
  });

  it("a process drawn anywhere else is as it was: no selection asked, no shell", () => {
    const page = renderProcess();
    expect(h.hostSelects).toEqual([false]);
    expect(page).not.toContain("data-step-panel-page");
    expect(h.playbookGets).toEqual([false]);
  });

  it("an automation page with it asks too, on its Map tab; without it, it does not", () => {
    h.search = "tab=map";
    const withPanel = renderToStaticMarkup(
      <AutomationObject id={RULE} frame={FRAME} stepPanel />
    );
    expect(h.hostSelects).toEqual([true]);
    expect(withPanel).toContain("data-step-panel-page");
    expect(withPanel).not.toContain("<aside");
    h.hostSelects = [];
    const without = renderToStaticMarkup(
      <AutomationObject id={RULE} frame={FRAME} />
    );
    expect(h.hostSelects).toEqual([false]);
    expect(without).not.toContain("data-step-panel-page");
  });

  it("the step panel belongs to the map: the Overview draws no panel shell and no flow", () => {
    h.search = "";
    const overview = renderToStaticMarkup(
      <AutomationObject id={RULE} frame={FRAME} stepPanel />
    );
    expect(h.hostSelects).toEqual([]);
    expect(overview).not.toContain("data-step-panel-page");
  });
});

describe("an automation's page", () => {
  const renderAutomation = () =>
    renderToStaticMarkup(<AutomationObject id={RULE} frame={FRAME} />);

  it("has three tabs, Overview first: the sentence beside how its runs are doing, then Map, then Runs", () => {
    h.search = "";
    const html = renderAutomation();
    const tabs = [
      ...html.matchAll(/role="tab"[^>]*>([\s\S]*?)<\/button>/g),
    ].map((m) => text(m[1]!).trim());
    expect(tabs).toEqual(["Overview", "Map", "Runs (12931)"]);
    const page = text(html);
    expect(page).toContain("What it does");
    expect(page).toContain("How it’s doing");
  });

  it("holds its act, and no door to another app", () => {
    const header = text(headerOf(renderAutomation()));
    expect(header.indexOf("Pause")).toBeGreaterThan(-1);
    expect(header).not.toContain("Open in app");
  });

  it("a start a process compiled is read-only: its owner is named and linked, and Pause stays", () => {
    h.rule = {
      ...(h.rule as object),
      compiledStartOf: { playbookId: PLAYBOOK, playbookName: "Weekly review" },
    };
    const html = renderAutomation();
    const page = text(html);
    expect(page).toContain(
      "This is how Weekly review starts. Change it on the process."
    );
    expect(html).toContain(`/${PLAYBOOK}`);
    expect(text(headerOf(html))).toContain("Pause");
  });

  it('names it by the vocabulary\'s noun, never "Rule"', () => {
    const html = renderAutomation();
    const header = text(headerOf(html));
    expect(header).toContain(resolveObjectNoun("automation"));
    expect(resolveObjectNoun("automation")).toBe("Automation");
    expect(header).not.toMatch(/\bRule\b/);
    // Its own words too: the id label and the pause confirmation.
    const page = text(html);
    expect(page).not.toContain("Rule id");
    expect(page).not.toContain("Pause rule");
  });
});

describe("a process page's When block", () => {
  const start = (over: Record<string, unknown>) => ({
    id: RULE,
    name: "Compiled rule name",
    role: "activator",
    triggerType: "cron",
    triggerConfig: { expression: "0 9 * * 1", timezone: "UTC" },
    status: "active",
    sortOrder: null,
    nextRunAt: null,
    ...over,
  });

  it("draws a start as its sentence with its on/off state, never the automation's name", () => {
    h.process = processRead({
      when: { automations: [start({})], workers: [], manualStart: true },
    });
    const page = text(renderProcess());
    expect(page).toContain(
      ruleWhenWords("cron", { expression: "0 9 * * 1", timezone: "UTC" }).text
    );
    expect(page).not.toContain("Compiled rule name");
    expect(page).toContain("Active");
  });

  it("an automation that is not a start keeps its name", () => {
    h.process = processRead({
      when: {
        automations: [start({ role: "member", name: "Weekly digest" })],
        workers: [],
        manualStart: false,
      },
    });
    expect(text(renderProcess())).toContain("Weekly digest");
  });
});

describe("a run's page", () => {
  const renderRun = () =>
    renderToStaticMarkup(
      <RunObject id={RUN} flowType="automation" frame={FRAME} />
    );

  it("opens the rule it is a run of", () => {
    const html = renderRun();
    expect(html).toContain(`href="/open/automation/${RULE}"`);
  });

  it("says its skipped steps, never only the one done", () => {
    expect(text(renderRun())).toContain("1 done · 5 skipped");
    expect(runStepsWords({ done: 3, failed: 1, skipped: 0 })).toBe(
      "3 done · 1 failed"
    );
  });

  it("holds its act, and no door to another app", () => {
    const header = text(headerOf(renderRun()));
    expect(header.indexOf("Run again")).toBeGreaterThan(-1);
    expect(header).not.toContain("Open in app");
  });
});
