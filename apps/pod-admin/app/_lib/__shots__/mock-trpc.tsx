/**
 * A fake tRPC client for the screenshot harness (readme beside this
 * file). It replaces `lib/trpc` in a `*.shot.dom.test.tsx` so a page body
 * renders with fixtures and no pod.
 *
 * Fixtures cannot drift silently: a procedure is named by a path that must
 * exist on `AppRouter` (`"views.adminList"`), and its data is typed as a deep
 * partial of that procedure's real output, so a renamed or retyped field the
 * fixture sets is a typecheck error. A procedure the page reads that no
 * fixture answers is recorded and reported by the harness: a page that
 * grows a read turns the shot red, never a silent blank.
 *
 * Fixture names only: nothing here is real pod data.
 */
import type { AppRouter } from "@synap-core/api-types";
import type { inferRouterOutputs } from "@trpc/server";

type Outputs = inferRouterOutputs<AppRouter>;

/** Every `<router>.<procedure>` of the app router. */
export type ProcPath = {
  [N in keyof Outputs & string]: `${N}.${keyof Outputs[N] & string}`;
}[keyof Outputs & string];

type OutputOf<P extends string> = P extends `${infer N}.${infer R}`
  ? N extends keyof Outputs
    ? R extends keyof Outputs[N]
      ? Outputs[N][R]
      : never
    : never
  : never;

type DeepPartial<T> = T extends Date
  ? T
  : T extends readonly (infer U)[]
    ? DeepPartial<U>[]
    : T extends object
      ? { [K in keyof T]?: DeepPartial<T[K]> }
      : T;

/** The data a fixture gives a procedure: the real output, every field optional. */
export type FixtureData<P extends ProcPath> = DeepPartial<OutputOf<P>>;

type Answer =
  | { kind: "ok"; data: unknown }
  | { kind: "failed"; message: string }
  | { kind: "loading" };

/** What one shot's reads answer. Build with `reads()`. */
export class Reads {
  readonly answers = new Map<string, Answer>();

  /** The read answers with this data. */
  ok<P extends ProcPath>(path: P, data: FixtureData<P>): this {
    this.answers.set(path, { kind: "ok", data });
    return this;
  }

  /** The read fails (a failed read, never an empty one). */
  failed<P extends ProcPath>(
    path: P,
    message = "The pod did not answer."
  ): this {
    this.answers.set(path, { kind: "failed", message });
    return this;
  }

  /** The read has not answered yet. */
  loading<P extends ProcPath>(path: P): this {
    this.answers.set(path, { kind: "loading" });
    return this;
  }
}

export const reads = (): Reads => new Reads();

let current = new Reads();
const unmocked = new Set<string>();

/** Makes these reads the ones the fake client answers; forgets the last shot's. */
export function installReads(next: Reads): void {
  current = next;
  unmocked.clear();
}

/** Procedures the rendered page read that no fixture answered. */
export function unmockedReads(): string[] {
  return [...unmocked].sort();
}

const noop = async () => undefined;

interface QueryOptions {
  enabled?: boolean;
}

function result(path: string, infinite: boolean, options?: QueryOptions) {
  const answer = current.answers.get(path);
  // As React Query: a read that is switched off asks nothing and is not loading.
  const off = options?.enabled === false;
  if (!answer && !off) unmocked.add(path);
  const state = answer ?? ({ kind: "loading" } as Answer);
  const data =
    state.kind === "ok"
      ? infinite
        ? { pages: [state.data], pageParams: [null] }
        : state.data
      : undefined;
  return {
    data,
    error: state.kind === "failed" ? new Error(state.message) : null,
    isLoading: state.kind === "loading" && !off,
    isPending: state.kind === "loading",
    isFetching: false,
    isFetchedAfterMount: state.kind !== "loading",
    isError: state.kind === "failed",
    isSuccess: state.kind === "ok",
    status:
      state.kind === "ok"
        ? "success"
        : state.kind === "failed"
          ? "error"
          : "pending",
    refetch: noop,
    isFetchNextPageError: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: noop,
  };
}

const mutation = () => ({
  mutate: () => undefined,
  mutateAsync: noop,
  reset: () => undefined,
  isPending: false,
  isError: false,
  error: null,
});

/** `trpc.useUtils()`: every door answers, none does anything. */
function utilsProxy(): unknown {
  const target = () => undefined;
  return new Proxy(target, {
    get: (_t, key) =>
      typeof key === "string" && key !== "then" ? utilsProxy() : undefined,
    apply: () => undefined,
  });
}

function procedure(path: string) {
  return {
    useQuery: (_input?: unknown, options?: QueryOptions) =>
      result(path, false, options),
    useInfiniteQuery: (_input?: unknown, options?: QueryOptions) =>
      result(path, true, options),
    useMutation: mutation,
  };
}

/** Drop-in for `export const trpc` of `lib/trpc`. */
export const trpc: unknown = new Proxy(
  {},
  {
    get: (_t, router) => {
      if (typeof router !== "string" || router === "then") return undefined;
      if (router === "useUtils") return utilsProxy;
      return new Proxy(
        {},
        {
          get: (_r, proc) =>
            typeof proc === "string" && proc !== "then"
              ? procedure(`${router}.${proc}`)
              : undefined,
        }
      );
    },
  }
);
