// @vitest-environment jsdom
/**
 * `useApproveScriptOnce`, the door that approves a script an agent filed to
 * run once with a key the person pastes. Pinned:
 *  - the proof is asked UP FRONT, over the job and the card's binding as the
 *    sensitive action `scriptOnce.approve`, and the key is NOT in what the
 *    challenge is asked over (the pod's digest leaves it out too);
 *  - the call carries the key and the proof, once;
 *  - the door keeps nothing of the call's input (`variables` stays empty), so
 *    the key is not held in this hook's state after sending;
 *  - the mutation is dropped from the query cache at once (`gcTime: 0`).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const KEY = "cf-KEY_9Zq81xLmNo-never-shown-again";
const PROOF = {
  kind: "passkey",
  challengeId: "00000000-0000-4000-8000-000000000001",
  credential: {},
};

const h = vi.hoisted(() => ({
  proved: [] as Array<{ subject: unknown; upFront: unknown }>,
  sent: [] as unknown[],
  options: [] as unknown[],
}));

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ presence: { sensitivity: { invalidate() {} } } }),
    scriptOnce: {
      approve: {
        useMutation: (opts: unknown) => {
          h.options.push(opts);
          return {
            isPending: false,
            isSuccess: false,
            error: null,
            reset() {},
            mutateAsync: async (input: unknown) => {
              h.sent.push(input);
              return { id: "j1", state: "queued" };
            },
          };
        },
      },
    },
  },
}));
vi.mock("./presence-provider", () => ({
  usePresence: () => ({
    prove: async (
      subject: unknown,
      _refusal: unknown,
      _progress: unknown,
      options?: { upFront?: boolean }
    ) => {
      h.proved.push({ subject, upFront: options?.upFront });
      return PROOF;
    },
  }),
}));
vi.mock("./use-sensitivity", () => ({ usePodSensitivity: () => null }));
vi.mock("./use-presence-grace", () => ({
  usePresenceGrace: () => ({ secondsLeft: 0 }),
}));

import { useApproveScriptOnce } from "./use-sensitive-actions";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  h.proved.length = 0;
  h.sent.length = 0;
  h.options.length = 0;
});

describe("useApproveScriptOnce", () => {
  it("proves over the job and the binding, never the key; sends the key once; keeps none of it", async () => {
    let door!: ReturnType<typeof useApproveScriptOnce>;
    function Probe() {
      door = useApproveScriptOnce();
      return null;
    }
    const host = document.createElement("div");
    document.body.appendChild(host);
    await act(async () => {
      root = createRoot(host);
      root.render(<Probe />);
    });

    const binding = "b".repeat(64);
    await act(async () => {
      await door.mutateAsync({
        jobId: "00000000-0000-4000-8000-0000000000aa",
        binding,
        secret: KEY,
      });
    });

    // The proof: asked before the first try, as the sensitive action, over
    // exactly the job and the binding.
    expect(h.proved).toHaveLength(1);
    expect(h.proved[0]!.upFront).toBe(true);
    expect(h.proved[0]!.subject).toMatchObject({
      action: {
        path: "scriptOnce.approve",
        input: { jobId: "00000000-0000-4000-8000-0000000000aa", binding },
      },
    });
    expect(JSON.stringify(h.proved)).not.toContain(KEY);

    // The call: the key and the proof, once.
    expect(h.sent).toEqual([
      {
        jobId: "00000000-0000-4000-8000-0000000000aa",
        binding,
        secret: KEY,
        presence: PROOF,
      },
    ]);

    // Nothing of the input is kept by the door, and the mutation is not
    // kept by the query cache.
    expect(door.variables).toBeUndefined();
    expect(JSON.stringify(door.data)).not.toContain(KEY);
    expect(h.options[0]).toMatchObject({ gcTime: 0 });
  });
});
