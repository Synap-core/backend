// @vitest-environment jsdom
/**
 * The proof-of-presence dialog never holds a person: a slow challenge is
 * said, a hung one ends in Try again, and a passkey prompt that never
 * answers can be left. It says why it asks again, and sees what was done
 * elsewhere once the page is seen again. In a real DOM; the pod and the browser's prompt are
 * stubbed, HeroUI's Modal draws in place.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { PRESENCE_REQUIRED } from "@synap-core/types/presence";

const h = vi.hoisted(() => ({
  challenge: vi.fn(),
  assert: vi.fn(),
  request: vi.fn(),
  setData: vi.fn(),
}));

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    presence: {
      challenge: { useMutation: () => ({ mutateAsync: h.challenge }) },
    },
    proposals: { get: { useQuery: () => ({ data: undefined }) } },
    useUtils: () => ({
      client: { proposals: { get: { query: h.request } } },
      proposals: { get: { setData: h.setData } },
    }),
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
  h.request.mockReset().mockResolvedValue({ id: ID, status: "pending" });
  h.setData.mockReset();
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

/** The person comes back to this page. */
const comeBack = async () => {
  Object.defineProperty(document, "visibilityState", {
    value: "visible",
    configurable: true,
  });
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
};

describe("a dialog left open past its challenge's life", () => {
  it("says it took too long, and asks to confirm again", async () => {
    h.challenge.mockImplementation(async () => challenge());
    await ask();
    await pass(110_000);
    await press("Confirm with your passkey");
    await pass(0);
    expect(h.assert).not.toHaveBeenCalled();
    expect(dialog()?.textContent).toContain(
      "That confirmation took too long. Confirm again."
    );
  });
});

describe("no way to confirm yet", () => {
  it("sets up this device here, with no other tab", async () => {
    h.challenge.mockImplementation(async () => challenge({ passkey: null }));
    await ask();
    await pass(0);
    expect(dialog()?.textContent).not.toContain("Add one under Security");
    expect(document.querySelector('a[href*="security"]')).toBeNull();
    await press("Set up this device");
    expect(document.querySelector("[data-panel]")).not.toBeNull();
    // Coming back while the panel works never takes it away.
    await comeBack();
    expect(h.challenge).toHaveBeenCalledTimes(1);
  });

  it("a passkey added elsewhere is seen when the page is seen again", async () => {
    h.challenge
      .mockImplementationOnce(async () => challenge({ passkey: null }))
      .mockImplementation(async () => challenge());
    await ask();
    await pass(0);
    await comeBack();
    expect(button("Confirm with your passkey").disabled).toBe(false);
  });
});

describe("Relay is the only way", () => {
  const relayOnly = async () =>
    challenge({ passkey: null, deviceKeys: [{ label: "iPhone" }] });

  it("leads with Relay, and an approval made there is seen on return", async () => {
    h.challenge.mockImplementation(relayOnly);
    const end = await ask();
    await pass(0);
    expect(
      document.querySelector("[data-presence-relay-lead]")?.textContent
    ).toContain("Approve it in Relay on iPhone");
    await comeBack();
    expect(end).toEqual({});
    const approved = { id: ID, status: "approved" };
    h.request.mockResolvedValue(approved);
    await comeBack();
    expect(h.setData).toHaveBeenLastCalledWith({ proposalId: ID }, approved);
    expect(end.error?.message).toBe("This request is already approved.");
    expect(dialog()).toBeNull();
  });
});
