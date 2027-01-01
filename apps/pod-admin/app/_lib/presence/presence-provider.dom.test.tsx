// @vitest-environment jsdom
/**
 * The proof-of-presence dialog never holds a person: a slow challenge is
 * said, a hung one ends in Try again, and a passkey prompt that never
 * answers can be left. In a real DOM; the pod and the browser's prompt are
 * stubbed, HeroUI's Modal draws in place.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { PRESENCE_REQUIRED } from "@synap-core/types/presence";

const h = vi.hoisted(() => ({
  challenge: vi.fn(),
  assert: vi.fn(),
}));

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    presence: {
      challenge: { useMutation: () => ({ mutateAsync: h.challenge }) },
    },
    proposals: { get: { useQuery: () => ({ data: undefined }) } },
  },
}));
vi.mock("../../../lib/passkey", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/passkey")>()),
  isPasskeyAssertionSupported: () => true,
  isPasskeySupported: () => true,
  getPasskeyAssertion: h.assert,
}));
vi.mock("./device-link/DeviceLinkPanel", () => ({
  DeviceLinkPanel: () => <div data-panel="" />,
}));
vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Pass = ({ children }: { children?: unknown }) => (
    <div>{children as never}</div>
  );
  return {
    ...real,
    Modal: ({ isOpen, children }: { isOpen?: boolean; children?: unknown }) =>
      isOpen ? <div role="dialog">{children as never}</div> : null,
    ModalContent: Pass,
    ModalHeader: Pass,
    ModalBody: Pass,
    ModalFooter: Pass,
  };
});

import { PresenceProvider, usePresence } from "./presence-provider";
import type { ProvePresence } from "./presence-model";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ID = "6c1f0a3e-0000-4000-8000-000000000001";
const challenge = (over = {}) => ({
  proposalId: ID,
  challengeId: "c1",
  expiresAt: new Date(Date.now() + 120_000).toISOString(),
  passkey: { challenge: "AAAA", rpId: "pod.test", allowCredentials: [] },
  deviceKeys: [],
  typed: { totp: false, recoveryCode: false },
  ...over,
});
const never = () => new Promise<never>(() => undefined);

let root: Root;
let prove: ProvePresence;
function Harness() {
  prove = usePresence().prove;
  return null;
}
const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const dialog = () => document.querySelector('[role="dialog"]');
const button = (label: string) => {
  const found = [...document.querySelectorAll("button")].find((b) =>
    b.textContent?.includes(label)
  );
  if (!found) throw new Error(`no button "${label}"`);
  return found;
};
const press = async (label: string) => {
  expect(button(label).disabled).toBe(false);
  await act(async () => button(label).click());
};

/** Ask, and hold how it ended. */
async function ask(upFront = false) {
  const end: { proof?: unknown; error?: Error } = {};
  await act(async () => {
    prove({ proposalId: ID }, PRESENCE_REQUIRED, undefined, { upFront }).then(
      (proof) => {
        end.proof = proof;
      },
      (err: Error) => {
        end.error = err;
      }
    );
  });
  return end;
}

beforeEach(() => {
  vi.useFakeTimers();
  h.challenge.mockReset();
  h.assert.mockReset();
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root.render(
      <PresenceProvider>
        <Harness />
      </PresenceProvider>
    )
  );
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("a slow or hung challenge", () => {
  it("shows what it waits for after a second, and Not now leaves", async () => {
    h.challenge.mockImplementation(never);
    const end = await ask(true);
    await pass(500);
    expect(dialog()).toBeNull();
    await pass(700);
    expect(dialog()?.textContent).toContain("Getting a confirmation");
    await press("Not now");
    expect(end.error?.name).toBe("PresenceDeclined");
    expect(dialog()).toBeNull();
  });

  it("a quick answer never shows the wait", async () => {
    h.challenge.mockResolvedValue(challenge({ passkey: null }));
    const end = await ask(true);
    await pass(0);
    expect(end.proof).toBeNull();
    await pass(2_000);
    expect(dialog()).toBeNull();
  });

  it("ends in Try again, which reads a new one", async () => {
    h.challenge
      .mockImplementationOnce(never)
      .mockImplementation(async () => challenge());
    await ask(true);
    await pass(15_500);
    expect(dialog()?.textContent).toContain("Couldn’t get a confirmation");
    await press("Try again");
    await pass(0);
    expect(h.challenge).toHaveBeenCalledTimes(2);
    expect(button("Confirm with your passkey").disabled).toBe(false);
  });
});

describe("a passkey prompt that never answers", () => {
  it("Not now stays on and closes the prompt; a late signature answers nothing", async () => {
    let sign: (credential: unknown) => void = () => undefined;
    h.challenge.mockImplementation(async () => challenge());
    h.assert.mockImplementation(
      () =>
        new Promise((resolve) => {
          sign = resolve;
        })
    );
    const first = await ask();
    await pass(0);
    await press("Confirm with your passkey");
    const signal = h.assert.mock.calls[0]![2] as AbortSignal;
    expect(signal.aborted).toBe(false);
    await press("Not now");
    expect(signal.aborted).toBe(true);
    expect(first.error?.name).toBe("PresenceDeclined");

    const second = await ask();
    await pass(0);
    await act(async () => sign({ id: "late" }));
    expect(second).toEqual({});
    expect(dialog()).not.toBeNull();
  });
});
