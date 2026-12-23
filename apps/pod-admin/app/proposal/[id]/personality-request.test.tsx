/**
 * An agent's ask to make, edit or archive a personality, on the review card
 * (the Review drawer and the request page draw the same body): the words the
 * agent would wear whole, an edit as a word diff, an archive as one line, and
 * "never changes access" said once. Rendered through the real page.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("../../(admin)/components/side-nav-role", () => ({
  useConsoleRole: () => "admin",
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/proposal",
  useRouter: () => ({ replace() {}, push() {} }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("next/dynamic", async () => {
  const { default: MarkdownView } =
    await import("../../_lib/object/content/markdown-view");
  return { default: () => MarkdownView };
});

const { state, ids } = vi.hoisted(() => ({
  state: { proposal: null as unknown, skills: [] as unknown[] },
  ids: {
    PROPOSAL: "11111111-1111-4111-8111-111111111111",
    AGENT: "55555555-5555-4555-8555-555555555555",
  },
}));

vi.mock("../../../lib/trpc", async () => ({
  trpc: {
    presence: (
      await import("../../_lib/presence/__tests__/trpc-double")
    ).presenceTrpcDouble(),
    useUtils: () => ({
      proposals: { invalidate() {}, get: { getData: () => undefined } },
      signals: { invalidate() {} },
    }),
    surfaces: { context: { useQuery: () => ({ data: { brand: null } }) } },
    /* The skills list `useAllSkills` pages through; other callers ask for none. */
    useQueries: (build: (t: unknown) => unknown[]) =>
      build({
        skills: {
          list: () => ({
            data: { skills: state.skills },
            isLoading: false,
            isError: false,
            refetch() {},
          }),
        },
      }),
    proposals: {
      get: {
        useQuery: () => ({
          data: state.proposal,
          isLoading: false,
          error: null,
          refetch() {},
        }),
      },
      source: {
        useQuery: () => ({
          data: {
            targets: [{ kind: "agent", id: ids.AGENT, label: "Claude-code" }],
          },
        }),
      },
      approve: {
        useMutation: () => ({
          mutate() {},
          mutateAsync: async () => ({}),
          isPending: false,
        }),
      },
      reject: { useMutation: () => ({ mutate() {}, isPending: false }) },
      rejectItem: {
        useMutation: () => ({ mutate() {}, isPending: false }),
      },
      restoreItem: {
        useMutation: () => ({ mutate() {}, isPending: false }),
      },
      revert: {
        useMutation: () => ({
          mutateAsync: async () => ({ success: true }),
          isPending: false,
        }),
      },
      reopen: {
        useMutation: () => ({
          mutateAsync: async () => ({}),
          isPending: false,
        }),
      },
      revise: { useMutation: () => ({ mutate() {}, isPending: false }) },
      // What work can start once it applied: none here.
      offers: {
        useQuery: () => ({
          data: undefined,
          isLoading: false,
          error: null,
          refetch() {},
        }),
      },
      approvalProgress: {
        useQuery: () => ({
          data: null,
          isError: false,
          isFetching: false,
          refetch() {},
        }),
      },
    },
    profiles: {
      get: {
        useQuery: () => ({
          data: undefined,
        }),
      },
    },
    entities: {
      get: { useQuery: () => ({ data: undefined, refetch() {} }) },
    },
    lifecycle: {
      statusOf: {
        useQuery: () => ({ data: undefined, isLoading: false, error: null }),
      },
    },
    documents: {
      get: {
        useQuery: () => ({ data: undefined, isLoading: false, error: null }),
      },
    },
    signals: {
      needsYou: {
        useQuery: () => ({
          data: {
            rows: { needs_you: [] },
            context: { timelineItems: 4, sessions: {}, rows: {} },
          },
          isError: false,
          refetch() {},
        }),
      },
      list: {
        useQuery: () => ({
          data: { signals: [] },
          isLoading: false,
          error: null,
        }),
      },
    },
    workspaces: { get: { useQuery: () => ({ data: undefined }) } },
    governanceRules: {
      actionModes: { useQuery: () => ({ data: undefined }) },
      create: { useMutation: () => ({ mutate() {}, isPending: false }) },
      setActionMode: { useMutation: () => ({ mutate() {}, isPending: false }) },
    },
  },
}));

import { ProposalReview } from "./ProposalReview";

const render = () =>
  renderToStaticMarkup(
    <ProposalReview proposalId={ids.PROPOSAL} identity="Grace Hopper" details />
  );
const text = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const count = (html: string, needle: string) => html.split(needle).length - 1;

const FIELDS = {
  slug: "release-editor",
  scope: "person",
  name: "Release editor",
  icon: null,
  description: "Writes the notes",
  instructions: "Write long release notes.",
  skills: ["system/synap/asks"],
  toolEmphasis: [] as string[],
  modelTier: null,
};

function ask(proposalType: string, data: Record<string, unknown>) {
  state.proposal = {
    id: ids.PROPOSAL,
    status: "pending",
    proposalType,
    targetType: "personality",
    targetId: "release-editor",
    targetName: "Release editor",
    agentActorName: "Claude-code",
    data: { data },
    request: { data },
    review: { changes: [] },
    createdAt: new Date().toISOString(),
    revision: 1,
    landed: [],
  };
}

beforeEach(() => {
  state.skills = [
    {
      id: "s1",
      name: "Asking well",
      slug: "system/synap/asks",
      kind: "instruction",
      approved: true,
    },
  ];
});

describe("an agent's personality ask on the review card", () => {
  it("a create shows the instructions whole, its skills by name", () => {
    const long = `${"Keep every note short and plain. ".repeat(60)}LASTWORDS`;
    ask("create", { ...FIELDS, instructions: long });
    const html = render();
    expect(html).toContain('data-proposed-document-body="whole"');
    expect(html).toContain("LASTWORDS");
    expect(text(html)).toContain("Asking well");
    expect(html).not.toContain("system/synap/asks<");
    expect(count(text(html), "Never changes access")).toBe(1);
    expect(text(html)).toContain("Approve");
  });

  it("an edit shows what changes, word by word, and only what changes", () => {
    ask("update", {
      ...FIELDS,
      name: "Release writer",
      instructions: "Write short release notes.",
      __before: FIELDS,
    });
    const html = render();
    expect(html).toContain("data-text-diff");
    expect(html).toMatch(/<del[^>]*>(<span[^>]*>[^<]*<\/span>)?[^<]*long/);
    expect(html).toMatch(/<ins[^>]*>(<span[^>]*>[^<]*<\/span>)?[^<]*short/);
    expect(html).toContain('data-record-field="name"');
    expect(text(html)).toContain("Release writer");
    expect(html).not.toContain('data-record-field="description"');
    expect(html).not.toContain('data-record-field="skills"');
    expect(count(text(html), "Never changes access")).toBe(1);
  });

  it("an archive is one line, with its verbs", () => {
    ask("archive", {
      slug: "release-editor",
      scope: "person",
      name: "Release editor",
      __before: FIELDS,
    });
    const html = render();
    expect(html).toContain('data-personality-request="archive"');
    expect(text(html)).toContain("Archive Release editor");
    expect(html).not.toContain("Write long release notes.");
    expect(html).not.toContain("data-proposed-record");
    expect(count(text(html), "Never changes access")).toBe(1);
    expect(text(html)).toContain("Approve");
  });
});
