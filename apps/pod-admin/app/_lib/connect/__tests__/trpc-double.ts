/**
 * The ONE test double of the `connectors` tRPC router, for a test whose
 * `lib/trpc` mock renders a page that reaches the web connect
 * (`useProviderConnect`: the capability page, a proposal's setup hand-over):
 *
 *   vi.mock("<path>/lib/trpc", async () => ({
 *     trpc: {
 *       connectors: (await import("<path>/app/_lib/connect/__tests__/trpc-double")).connectorsTrpcDouble(state),
 *       …
 *     },
 *   }));
 *
 * `state.providers` is `connectors.providers`' answer (undefined = still
 * reading), `state.failed` a failed read; `state.sessionCalls` and
 * `state.disconnectCalls` record what the page sent.
 */

export interface ConnectorsDoubleState {
  providers?: unknown;
  failed?: boolean;
  sessionCalls: unknown[];
  disconnectCalls: unknown[];
}

export function connectorsDoubleState(): ConnectorsDoubleState {
  return { sessionCalls: [], disconnectCalls: [] };
}

/**
 * `source` is the state, or a getter for a test that swaps its state object
 * between tests (it is read at each call, never captured).
 */
export function connectorsTrpcDouble(
  source: ConnectorsDoubleState | (() => ConnectorsDoubleState)
) {
  const read = () => (typeof source === "function" ? source() : source);
  return {
    providers: {
      useQuery: () => {
        const state = read();
        return {
          data: state.failed ? undefined : state.providers,
          isLoading: !state.failed && state.providers === undefined,
          isError: Boolean(state.failed),
          error: state.failed
            ? { message: "boom", data: { code: "INTERNAL_SERVER_ERROR" } }
            : null,
          refetch: async () => ({ data: state.providers, error: null }),
        };
      },
    },
    session: {
      useMutation: () => ({
        mutate: (input: unknown) => read().sessionCalls.push(input),
        isPending: false,
      }),
    },
    disconnect: {
      useMutation: () => ({
        mutate: (input: unknown) => read().disconnectCalls.push(input),
        isPending: false,
      }),
    },
  };
}
