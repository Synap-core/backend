/**
 * The ONE test double of the `shares` tRPC router, for a test whose
 * `lib/trpc` mock renders a page that draws Share with a document (its
 * Public copy section reads `shares.publicCopy` and holds the publish,
 * revoke and policy mutations):
 *
 *   vi.mock("<path>/lib/trpc", async () => ({
 *     trpc: {
 *       shares: (await import("<path>/app/_lib/object/share/__tests__/shares-trpc-double")).sharesTrpcDouble(),
 *       …
 *     },
 *   }));
 *
 * By default the read has not answered (the popover was never opened, so
 * the section asks nothing) and no mutation runs; a test that drives the
 * section passes its own answer.
 */
export const PLAIN_PAGE_SENDING = {
  partOf: null,
  reads: [],
  pageFingerprint: "f1",
  versions: {
    revision: 1,
    newest: {
      id: "v1",
      number: 1,
      createdAt: new Date("2026-12-26T10:00:00Z"),
      isCurrent: true,
    },
    released: null,
  },
};

export function sharesTrpcDouble(
  status: { data?: unknown; error?: unknown } = {}
) {
  const mutation = () => ({
    isPending: false,
    mutateAsync: async () => ({}),
  });
  return {
    publicCopy: {
      useQuery: () => ({
        data: status.data,
        error: status.error ?? null,
        refetch: async () => ({}),
      }),
    },
    // The live link itself, and what the button shows: not answered.
    publicLink: {
      useQuery: () => ({
        data: undefined,
        error: null,
        refetch: async () => ({}),
      }),
    },
    sharedNow: { useQuery: () => ({ data: undefined, error: null }) },
    publish: { useMutation: mutation },
    revokePublication: { useMutation: mutation },
    setPolicy: { useMutation: mutation },
    // Share with a person: a page that draws Share for a view reads these
    // only once the popover opens, so by default nothing is asked. It also
    // holds `workspaces.addMember`, which the page's own mock provides.
    listViewCopies: {
      useQuery: () => ({
        data: undefined,
        error: null,
        refetch: async () => ({}),
      }),
    },
    viewPerson: {
      useQuery: () => ({
        data: undefined,
        error: null,
        isFetching: false,
        refetch: async () => ({}),
      }),
    },
    shareViewCopy: { useMutation: mutation },
    // What sending a web page sends: a page with one version, as it is now,
    // that reads nothing. Asked only once Share is open on one.
    pageSending: {
      useQuery: (
        _input?: unknown,
        { enabled = true }: { enabled?: boolean } = {}
      ) => ({
        data: enabled ? PLAIN_PAGE_SENDING : undefined,
        error: null,
        refetch: async () => ({ data: PLAIN_PAGE_SENDING, error: null }),
      }),
    },
    // A made page shared by name: asked only once Share is open on one.
    listPageShares: {
      useQuery: () => ({
        data: undefined,
        error: null,
        refetch: async () => ({ data: undefined }),
      }),
    },
    sharePage: { useMutation: mutation },
    updatePage: { useMutation: mutation },
    unsharePage: { useMutation: mutation },
  };
}
