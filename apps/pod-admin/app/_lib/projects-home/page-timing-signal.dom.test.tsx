// @vitest-environment jsdom
/**
 * The page-timing runner's stop signals (`scripts/page-timing/config.json`) on
 * the real Home and approval pages: the clock must not stop on what a page
 * draws before its reads answer. The morning brief's "History" button is such
 * a link, and the old Home selector matched it.
 *
 * The page is drawn as the server draws it, over a tRPC client answered by
 * path; a path with no answer is still loading. Not covered: the real browser
 * run on the lab pod.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ConsoleRoleProvider } from "../../(admin)/components/side-nav-role";

const pod = vi.hoisted(() => ({ reads: {} as Record<string, unknown> }));

vi.mock("../../../lib/trpc", () => {
  const node = (path: string[]): unknown =>
    new Proxy(
      {},
      {
        get(_target, prop) {
          if (typeof prop !== "string") return undefined;
          if (prop === "useQuery") {
            return () => {
              const data = pod.reads[path.join(".")];
              return {
                data,
                isError: false,
                isLoading: data === undefined,
                isFetching: false,
                error: null,
                refetch: () => undefined,
              };
            };
          }
          if (prop === "useMutation") {
            return () => ({ mutate: () => undefined, isPending: false });
          }
          if (prop === "useUtils") return () => node([]);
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
// Not what is timed here: the microphone, a member's cards, the security
// nudge, and the passkey door behind Approve all.
vi.mock("../command-bar/voice-door", () => ({
  useVoiceDoor: () => ({ shown: false }),
}));
vi.mock("../../(admin)/home/_lib/member-cards", () => ({
  MemberHomeCards: () => null,
}));
vi.mock("../../(admin)/components/recovery-codes-nudge", () => ({
  SecurityNudge: () => null,
}));
vi.mock("../presence/use-approve", () => ({
  useBatchApproveProposals: () => ({
    mutateAsync: async () => ({ results: [] }),
    isPending: false,
  }),
}));

// Loaded with the file, before any test's clock runs: the first test used to
// pay for the whole page and ran out of its 5 seconds on a busy machine.
import HomePage from "../../(admin)/home/page";
import { ReviewSetPage } from "../../(admin)/review/_lib/review-set";

const ROOT = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../scripts/page-timing"
);
const config = JSON.parse(readFileSync(join(ROOT, "config.json"), "utf8")) as {
  pages: Array<{ key: string; signal: { contentSelector?: string } }>;
};

const PROJECT = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Project 1",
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
};
const PROPOSAL = {
  id: "7a000000-0000-4000-8000-000000000001",
  status: "pending",
  proposalType: "create",
  targetType: "task",
  targetName: "Draft the launch post",
  createdAt: new Date("2026-10-24T08:00:00.000Z"),
  agentActorName: "Claude-code",
  data: {},
  viewerCanReview: true,
  revisionHistory: [],
  class: "objectWork",
  revertable: true,
};

/** Draw the page inside the shell's `<main>`; what the runner would read. */
function draw(key: string, page: ReactElement) {
  const selector = config.pages.find((p) => p.key === key)?.signal
    .contentSelector;
  if (!selector) throw new Error(`no contentSelector for ${key}`);
  document.body.innerHTML = renderToStaticMarkup(
    <ConsoleRoleProvider role="admin">
      <main>{page}</main>
    </ConsoleRoleProvider>
  );
  return {
    content: document.querySelector(selector) !== null,
    busy: document.querySelector('main [aria-busy="true"]') !== null,
  };
}

const home = () => draw("home", <HomePage />);
const approval = () => draw("approval", <ReviewSetPage param={PROPOSAL.id} />);

beforeEach(() => {
  pod.reads = {};
});

describe("the page-timing stop signals", () => {
  it("Home: a link drawn before any read is not content, a project is", () => {
    const loading = home();
    // The trap is there: the page already draws console links.
    expect(document.querySelector('main a[href^="/"]')).not.toBeNull();
    expect(loading.content).toBe(false);
    pod.reads["projects.adminList"] = [PROJECT];
    expect(home().content).toBe(true);
  });

  it("Home: busy until every section's skeleton is gone", () => {
    pod.reads = {
      "projects.adminList": [PROJECT],
      "signals.list": { signals: [] },
      "agentUsers.roster": { agents: [], computers: [] },
    };
    expect(home().busy).toBe(true); // the morning brief still loads
    pod.reads["notifCenter.list"] = { notifications: [] };
    expect(home().busy).toBe(false);
  });

  it("approval: content is a request of the set, never the empty page", () => {
    expect(approval().content).toBe(false);
    pod.reads["proposals.list"] = {
      items: [PROPOSAL],
      pagination: { hasMore: false },
    };
    expect(approval().content).toBe(true);
  });
});
