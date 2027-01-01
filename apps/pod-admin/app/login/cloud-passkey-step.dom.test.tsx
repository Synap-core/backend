// @vitest-environment jsdom
/**
 * `/login` for a browser that is already signed in, MOUNTED: the pod's
 * status answer goes through the real rule (`cloudPasskeyOffer`) to what the
 * person sees. The rule's every condition is `cloud-passkey-offer.test.ts`;
 * this file proves the page reads it.
 *
 * Rows:
 *  - a Synap Cloud sign-in of an account with no other way in sees the step,
 *    and nothing navigates (rules out "always straight on");
 *  - an account with a way in goes straight on (rules out "always the step");
 *  - "Not now" leaves and is remembered for this account;
 *  - a passkey added leaves;
 *  - a pod that never answers holds nobody: they go on after a short wait.
 *
 * Stood in: the status read, the router, the passkeys card (its own tests
 * cover adding) and the browser's passkey support.
 */
import { createElement } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountRecoveryStatus } from "@synap-core/types/account-recovery";

const nav = vi.hoisted(() => {
  const state = { replaced: [] as string[] };
  // One router for every render, as Next.js gives.
  const router = {
    replace: (to: string) => void state.replaced.push(to),
    push() {},
    refresh() {},
  };
  return Object.assign(state, { router });
});
const pod = vi.hoisted(() => ({
  podHeldFactor: false as boolean,
  silent: false as boolean,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/login",
  useRouter: () => nav.router,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../../lib/passkey", () => ({ isPasskeySupported: () => true }));
vi.mock("../../lib/account-recovery", () => ({
  recoveryApi: {
    status: async () => {
      if (pod.silent) await new Promise(() => {});
      return {
        ok: true,
        data: {
          recoveryCodes: {
            set: false,
            remaining: 0,
            total: 0,
            createdAt: null,
          },
          courier: { configured: false, status: "catchall" },
          cloud: { trust: "sign_in", available: true, canEdit: true },
          session: { privileged: true, cloudOnly: true, canManage: true },
          account: { podHeldFactor: pod.podHeldFactor },
        } satisfies AccountRecoveryStatus,
      };
    },
  },
}));
vi.mock("../_lib/passkeys/passkeys-card", () => ({
  PasskeysCard: (p: { onAdded?: () => void }) =>
    createElement(
      "button",
      { type: "button", "data-test-added": "", onClick: () => p.onAdded?.() },
      "stand-in card"
    ),
}));

import { cloudPasskeySkipKey } from "../_lib/passkeys/cloud-passkey-offer";
import { CloudPasskeyStep, OFFER_WAIT_MS } from "./CloudPasskeyStep";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const DESTINATION = "/device?code=ABCD-EFGH";
const ID = "identity-1";
let root: Root | null = null;

beforeEach(() => {
  nav.replaced = [];
  pod.podHeldFactor = false;
  pod.silent = false;
  window.localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

async function mount() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<CloudPasskeyStep returnTo={DESTINATION} identityId={ID} />);
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

const $ = (sel: string) => document.querySelector<HTMLElement>(sel);

describe("/login after a Synap Cloud sign-in", () => {
  it("an account whose only way in is Synap Cloud is offered the passkey step, and stays", async () => {
    await mount();
    expect($("[data-cloud-passkey-step]")).not.toBeNull();
    expect(document.body.textContent).toContain("Add a passkey for this pod");
    expect(nav.replaced).toEqual([]);
  });

  it("an account with a way in goes straight on, with no card in between", async () => {
    pod.podHeldFactor = true;
    await mount();
    expect($("[data-app-opening=unknown]")).not.toBeNull();
    expect(document.querySelectorAll("button")).toHaveLength(0);
    expect($("[data-cloud-passkey-step]")).toBeNull();
    expect(nav.replaced).toEqual([DESTINATION]);
  });

  it("Not now leaves, and is remembered for this account", async () => {
    await mount();
    await act(async () => $("[data-cloud-passkey-skip]")!.click());
    expect(nav.replaced).toEqual([DESTINATION]);
    expect(window.localStorage.getItem(cloudPasskeySkipKey(ID))).toBe("1");

    // Next Cloud sign-in of the same account: straight on.
    act(() => root?.unmount());
    root = null;
    nav.replaced = [];
    await mount();
    expect($("[data-cloud-passkey-step]")).toBeNull();
    expect(nav.replaced).toEqual([DESTINATION]);
  });

  it("a passkey added leaves for the destination", async () => {
    await mount();
    await act(async () => $("[data-test-added]")!.click());
    expect(nav.replaced).toEqual([DESTINATION]);
  });

  it("a pod that never answers holds nobody", async () => {
    pod.silent = true;
    vi.useFakeTimers();
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(<CloudPasskeyStep returnTo={DESTINATION} identityId={ID} />);
    });
    await act(async () => void vi.advanceTimersByTime(OFFER_WAIT_MS - 1));
    expect(nav.replaced).toEqual([]);
    await act(async () => void vi.advanceTimersByTime(1));
    expect(nav.replaced).toEqual([DESTINATION]);
  });
});
