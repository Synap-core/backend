/**
 * A vault import's proposal, waiting (decision 99b638b1), and the tRPC double
 * its review page reads, shared by `vault-steps.test.tsx` (rendered on the
 * server) and `vault-steps.dom.test.tsx` (mounted and pressed). Its records:
 * two notes; its projects: Alpha (its note says so, ticked) and Beta (only
 * its folder, filed unticked, `not_confirmed`); its views: Alpha's, and one
 * per kind; one view's reason held back.
 */
import { useEffect, useRef, useState } from "react";
import { presenceTrpcDouble } from "../../_lib/presence/__tests__/trpc-double";

export const VAULT_IDS = {
  PROPOSAL: "11111111-1111-4111-8111-1111111111a1",
  AGENT: "55555555-5555-4555-8555-5555555555a5",
  EXISTING_PROJECT: "77777777-7777-4777-8777-7777777777a7",
} as const;

/** What the page reads, and every per-item door it called. */
export const vaultState = {
  proposal: null as unknown,
  calls: [] as Array<{ door: string; input: unknown }>,
  /** Per-item writes waiting for the pod's answer, oldest first. */
  waiting: [] as Array<{
    door: string;
    succeed: () => void;
    fail: (err: unknown) => void;
  }>,
  /** How many times the page asked to read the request again. */
  invalidated: 0,
};

export function vaultStructure(over: Record<string, unknown> = {}) {
  return {
    projects: [
      {
        ref: "p-alpha",
        name: "Alpha",
        folder: "Projects/Alpha",
        notes: 12,
        signal: "frontmatter",
        tickedByDefault: true,
        existingProjectId: VAULT_IDS.EXISTING_PROJECT,
        viewRef: "v-alpha",
      },
      {
        ref: "p-beta",
        name: "Beta",
        folder: "Projects/Beta",
        notes: 3,
        signal: "folder",
        tickedByDefault: false,
        existingProjectId: null,
        viewRef: null,
      },
    ],
    views: [
      {
        ref: "v-alpha",
        name: "Alpha notes",
        viewType: "table",
        basis: "project",
        projectRef: "p-alpha",
        records: 12,
        tickedByDefault: true,
      },
      {
        ref: "v-notes",
        name: "Notes",
        viewType: "list",
        basis: "kind",
        kind: "note",
        records: 40,
        tickedByDefault: true,
      },
      {
        ref: "v-journal",
        name: "Journal",
        viewType: "table",
        basis: "folder",
        folder: "Journal",
        records: 9,
        tickedByDefault: true,
      },
    ],
    withheld: { views: "WITHHELD-VIEWS-REASON" },
    ...over,
  };
}

/** The run's proposal: records, projects and views in one graph. */
export function vaultProposal(
  opts: {
    status?: string;
    dispositions?: Record<string, unknown>;
    structure?: unknown;
  } = {}
) {
  const data = {
    operations: [
      {
        op: "create_entity",
        ref: "e0",
        profileSlug: "note",
        title: "NOTE-ONE",
      },
      {
        op: "create_entity",
        ref: "e1",
        profileSlug: "note",
        title: "NOTE-TWO",
      },
      { op: "create_project", ref: "p-alpha", name: "Alpha", resilient: true },
      { op: "create_project", ref: "p-beta", name: "Beta", resilient: true },
      { op: "create_view", ref: "v-alpha", name: "Alpha notes", type: "table" },
      { op: "create_view", ref: "v-notes", name: "Notes", type: "list" },
      { op: "create_view", ref: "v-journal", name: "Journal", type: "table" },
    ],
    ...(opts.structure === null
      ? {}
      : { vaultStructure: opts.structure ?? vaultStructure() }),
    dispositions: opts.dispositions ?? {
      "p-beta": { status: "reject", reasonCode: "not_confirmed" },
    },
  };
  return {
    id: VAULT_IDS.PROPOSAL,
    workspaceId: null,
    targetType: "entity",
    targetId: null,
    targetName: null,
    proposalType: "create",
    status: opts.status ?? "pending",
    agentUserId: VAULT_IDS.AGENT,
    governanceReason: null,
    createdAt: new Date(Date.now() - 3_600_000),
    reviewedAt: new Date(Date.now() - 1_000),
    authorName: "Importer",
    agentActorName: "Importer",
    approverName: null,
    revertable: false,
    data,
    request: { targetType: "entity", changeType: "create", data },
    review: {
      changes: [],
      graph: {
        entities: [
          { ref: "e0", profileSlug: "note", title: "NOTE-ONE" },
          { ref: "e1", profileSlug: "note", title: "NOTE-TWO" },
        ],
        relations: [],
        projects: [
          { ref: "p-alpha", name: "Alpha" },
          { ref: "p-beta", name: "Beta" },
        ],
        views: [
          {
            ref: "v-alpha",
            name: "Alpha notes",
            viewType: "table",
            memberCount: 0,
          },
          { ref: "v-notes", name: "Notes", viewType: "list", memberCount: 0 },
          {
            ref: "v-journal",
            name: "Journal",
            viewType: "table",
            memberCount: 0,
          },
        ],
      },
    },
  };
}

const idle = { mutate() {}, isPending: false };
const read = (data: unknown) => ({
  useQuery: () => ({
    data,
    isLoading: false,
    isError: false,
    isFetching: false,
    error: null,
    refetch() {},
  }),
});
interface DoorCallbacks {
  onSuccess?: () => void;
  onError?: (err: unknown) => void;
}

/**
 * A per-item door: each call is kept in `calls` and waits in `waiting` until
 * the test answers it. As in TanStack Query v5 (`MutationObserver#notify`
 * runs a call's callbacks only while it has listeners), the hook's callbacks
 * always run, a call's only while its component is mounted.
 */
const door = (name: string) => ({
  useMutation: (hook: DoorCallbacks = {}) => {
    const [isPending, setPending] = useState(false);
    const mounted = useRef(true);
    useEffect(() => {
      mounted.current = true;
      return () => {
        mounted.current = false;
      };
    }, []);
    return {
      isPending,
      mutate: (input: unknown, call: DoorCallbacks = {}) => {
        vaultState.calls.push({ door: name, input });
        setPending(true);
        const settle = (err?: { error: unknown }) => {
          if (mounted.current) setPending(false);
          if (err) hook.onError?.(err.error);
          else hook.onSuccess?.();
          if (!mounted.current) return;
          if (err) call.onError?.(err.error);
          else call.onSuccess?.();
        };
        vaultState.waiting.push({
          door: name,
          succeed: () => settle(),
          fail: (error) => settle({ error }),
        });
      },
    };
  },
});

/** The tRPC double the review page reads (the `lib/trpc` mock's `trpc`). */
export function vaultTrpcDouble() {
  return {
    presence: presenceTrpcDouble(),
    useUtils: () => ({
      proposals: {
        invalidate() {
          vaultState.invalidated++;
        },
        get: { getData: () => undefined },
      },
      signals: { invalidate() {} },
    }),
    useQueries: () => [],
    surfaces: { context: read({ brand: null }) },
    proposals: {
      get: {
        useQuery: () => ({
          data: vaultState.proposal,
          isLoading: false,
          isFetching: false,
          error: null,
          refetch() {},
        }),
      },
      source: read({
        targets: [{ kind: "agent", id: VAULT_IDS.AGENT, label: "Importer" }],
      }),
      approve: {
        useMutation: () => ({
          ...idle,
          mutateAsync: async () => ({}),
        }),
      },
      reject: { useMutation: () => idle },
      revise: { useMutation: () => idle },
      rejectItem: door("rejectItem"),
      restoreItem: door("restoreItem"),
      revertItem: door("revertItem"),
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
      offers: read(undefined),
      approvalProgress: read(null),
      repairOptions: read({ repairable: false }),
      repair: { useMutation: () => idle },
    },
    profiles: { get: { useQuery: () => ({ data: undefined }) } },
    entities: {
      get: {
        useQuery: () => ({
          data: undefined,
          isLoading: false,
          error: null,
          refetch() {},
        }),
      },
    },
    lifecycle: { statusOf: read(undefined) },
    documents: { get: read(undefined) },
    signals: {
      needsYou: read({
        rows: { needs_you: [] },
        context: { timelineItems: 4, sessions: {}, rows: {} },
      }),
      list: read({ signals: [] }),
    },
    workspaces: { get: { useQuery: () => ({ data: undefined }) } },
    governanceRules: {
      actionModes: { useQuery: () => ({ data: undefined }) },
      create: { useMutation: () => idle },
      setActionMode: { useMutation: () => idle },
    },
  };
}
