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
 * `state.disconnectCalls` record what the page sent. Optional answers (a
 * call is only answered when one is set, so a test that never sets them
 * sees a call that never returns): `sessionAnswer` (the pod hands a sign-in
 * link), `sessionRefusal` / `disconnectRefusal` (the pod refuses, with its
 * own English and a code). `connectionsFor` is
 * `connectors.connectionsFor`' answer (the shared connection row; undefined =
 * still reading).
 */

export interface ConnectorsDoubleState {
  providers?: unknown;
  failed?: boolean;
  sessionCalls: unknown[];
  disconnectCalls: unknown[];
  sessionAnswer?: { connectLink: string };
  sessionRefusal?: DoubleRefusal;
  disconnectRefusal?: DoubleRefusal;
  connectionsFor?: unknown;
  /** `connectors.connections`' answer (an add or a reconnect reads it). */
  connections?: Array<{ provider: string; connectionId: string }>;
}

/** A tRPC refusal as a page's `onError` receives it. */
export interface DoubleRefusal {
  message: string;
  data: { code: string };
}

interface MutateOpts<T> {
  onSuccess?: (data: T) => void;
  onError?: (err: DoubleRefusal) => void;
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
        mutate: (
          input: unknown,
          opts?: MutateOpts<{ connectLink: string }>
        ) => {
          const state = read();
          state.sessionCalls.push(input);
          if (state.sessionRefusal) opts?.onError?.(state.sessionRefusal);
          else if (state.sessionAnswer) opts?.onSuccess?.(state.sessionAnswer);
        },
        isPending: false,
      }),
    },
    // Read only for another account or a reconnect (`add` / `replaces`).
    connections: {
      useQuery: () => ({
        data: read().connections,
        error: null,
        refetch: async () => ({ data: read().connections, error: null }),
      }),
    },
    connectionsFor: {
      useQuery: () => {
        const answer = read().connectionsFor;
        return {
          data: answer,
          isLoading: answer === undefined,
          isError: false,
          error: null,
          refetch: async () => ({ data: answer, error: null }),
        };
      },
    },
    disconnect: {
      useMutation: () => ({
        mutate: (input: unknown, opts?: MutateOpts<{ success: true }>) => {
          const state = read();
          state.disconnectCalls.push(input);
          if (state.disconnectRefusal) opts?.onError?.(state.disconnectRefusal);
        },
        isPending: false,
      }),
    },
  };
}

/**
 * The `preferences` code-host doors the web connect reaches for GitHub
 * (`codeHostConnections`, `connectCodeHost`). A test that renders
 * `useProviderConnect` mounts it beside the connectors double:
 * `preferences: codeHostTrpcDouble(() => state.codeHost)`.
 * `connections` is the read's `connections` (undefined = still reading).
 */
export interface CodeHostDoubleState {
  connections?: unknown[];
  failed?: boolean;
  startCalls: number;
  /** The input of the last connect call (`{ returnTo }`). */
  startInput?: unknown;
  startAnswer?: { authorizeUrl: string };
  startRefusal?: DoubleRefusal & {
    data: { code: string; reasonCode?: string };
  };
}

export function codeHostDoubleState(): CodeHostDoubleState {
  return { startCalls: 0 };
}

export function codeHostTrpcDouble(
  source: CodeHostDoubleState | (() => CodeHostDoubleState)
) {
  const read = () => (typeof source === "function" ? source() : source);
  return {
    codeHostConnections: {
      useQuery: () => {
        const state = read();
        return {
          data: state.failed
            ? undefined
            : state.connections
              ? {
                  connected: state.connections.length > 0,
                  connections: state.connections,
                }
              : undefined,
          isError: Boolean(state.failed),
          error: state.failed
            ? { message: "boom", data: { code: "INTERNAL_SERVER_ERROR" } }
            : null,
          refetch: async () => ({ data: undefined, error: null }),
        };
      },
    },
    connectCodeHost: {
      useMutation: () => ({
        mutate: (
          input: unknown,
          opts?: MutateOpts<{ authorizeUrl: string }>
        ) => {
          const state = read();
          state.startCalls += 1;
          state.startInput = input;
          if (state.startRefusal) opts?.onError?.(state.startRefusal);
          else if (state.startAnswer) opts?.onSuccess?.(state.startAnswer);
        },
        isPending: false,
      }),
    },
  };
}
