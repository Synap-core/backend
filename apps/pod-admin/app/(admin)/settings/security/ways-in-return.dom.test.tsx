// @vitest-environment jsdom
/**
 * "Ways to confirm it's you" drawn on the onboarding step, MOUNTED: every
 * "Sign in again" it offers comes back to the step.
 *
 * The bug (founder, lab pod on v1.2.12, 19 Dec 2026): on `/start/access` a
 * card said "This needs a recent sign-in" → "Sign in again", and the sign-in
 * returned to `/settings/security`. The recovery codes card and the
 * authenticator app card each held a fixed link; only the passkeys card was
 * given the section's `returnTo`.
 *
 * Driven for real: the authenticator app card (its add refused with
 * `STEP_UP_REQUIRED`) and the recovery codes card (its create refused with
 * `reauth_required`), so each shows its own "Sign in again" link, read back
 * the way `/login` reads it.
 *
 * Stood in: the pod (tRPC, the factor doors) and the cards this file does not
 * drive. The passkeys card is stood in too: only the `returnTo` it is handed
 * is read (it builds its link with the same `signInHref`).
 */
import { createElement } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AccountRecoveryStatus } from "@synap-core/types/account-recovery";

const seen = vi.hoisted(() => ({
  passkeysReturnTo: null as string | null,
  passkeysQuiet: undefined as boolean | undefined,
}));

vi.mock("../../../../lib/trpc", () => {
  const stepUp = () =>
    Object.assign(new Error("This needs a recent sign-in."), {
      data: { reasonCode: "STEP_UP_REQUIRED" },
    });
  const answers: Record<string, unknown> = {
    "presence.totp.get": null,
    "users.me": { id: "user-1" },
    // Holds a passkey at the pod: "Sign in again" is the way on.
    "presence.factors": { passkeys: 1, hasPassword: false },
  };
  const leaf = (path: string): unknown =>
    new Proxy(() => undefined, {
      get(_t, key: string) {
        if (key === "useQuery")
          return () => ({
            data: answers[path],
            isLoading: false,
            isError: false,
            isSuccess: true,
            refetch: () => undefined,
          });
        if (key === "useMutation")
          return () => ({
            mutateAsync: async () => {
              throw stepUp();
            },
            isPending: false,
            reset() {},
          });
        if (key === "useUtils") return () => leaf("utils");
        if (key === "invalidate") return async () => undefined;
        return leaf(path ? `${path}.${key}` : key);
      },
    });
  return { trpc: leaf("") };
});
vi.mock("../../../_lib/presence/use-factor-doors", () => ({
  useConfirmTotp: () => async () => undefined,
  useGenerateRecoveryCodes: () => async () => ({
    ok: false,
    status: 403,
    error: "reauth_required",
    message: "Sign in again.",
  }),
}));
vi.mock("../../../_lib/passkeys/passkeys-card", () => ({
  PasskeysCard: (p: { returnTo: string; quiet?: boolean }) => {
    seen.passkeysReturnTo = p.returnTo;
    seen.passkeysQuiet = p.quiet;
    return null;
  },
}));
vi.mock("../../../_lib/presence/ways-in/ways-in-header", () => ({
  WaysInHeader: () => null,
}));
vi.mock("../../../_lib/presence/ways-in/device-keys-card", () => ({
  DeviceKeysCard: () => null,
}));
vi.mock("../../../_lib/presence/device-link/DeviceLinkRequests", () => ({
  DeviceLinkRequests: () => null,
}));
vi.mock("../../components/recovery-codes-nudge", () => ({
  invalidateRecoveryCodesState: () => undefined,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/start/access",
  useRouter: () => ({ replace() {}, push() {}, refresh() {} }),
  useSearchParams: () => new URLSearchParams(),
}));

import { WaysInSection } from "./SecurityView";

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

const STEP = "/start/access";
const STATUS: AccountRecoveryStatus = {
  recoveryCodes: { set: false, remaining: 0, total: 0, createdAt: null },
  courier: { configured: false, status: "catchall" },
  cloud: { trust: "sign_in", available: true, canEdit: true },
  session: { privileged: true, cloudOnly: false, canManage: true },
  account: { podHeldFactor: true },
};

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

function buttonNamed(name: string): HTMLElement {
  const b = [...document.querySelectorAll<HTMLElement>("button")].find(
    (el) => el.textContent?.trim() === name
  );
  expect(b, `a "${name}" button`).toBeDefined();
  return b!;
}

/** Where a sign-in link brings the person back, read as `/login` reads it. */
function destinationOf(href: string): { path: string; refresh: string | null } {
  const url = new URL(href, window.location.origin);
  expect(url.pathname).toBe("/login");
  const back = new URL(
    url.searchParams.get("return") ?? "/",
    window.location.origin
  );
  return { path: back.pathname, refresh: url.searchParams.get("refresh") };
}

describe("ways to confirm it's you on /start/access", () => {
  it("every Sign in again comes back to the step", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        createElement(WaysInSection, {
          returnTo: STEP,
          status: { kind: "ready", data: STATUS },
          onCodesChanged: async () => undefined,
          email: "a@b.c",
        })
      );
    });
    await settle();

    // Each card asks for a recent sign-in.
    await act(async () => buttonNamed("Add an authenticator app").click());
    await settle();
    await act(async () => buttonNamed("Create recovery codes").click());
    await settle();

    const links = [...document.querySelectorAll<HTMLAnchorElement>("a")]
      .filter((a) => a.textContent?.trim() === "Sign in again")
      .map((a) => a.getAttribute("href") ?? "");
    // One per driven card: the authenticator app's and the recovery codes'.
    expect(links).toHaveLength(2);
    for (const href of links) {
      expect(destinationOf(href), href).toEqual({ path: STEP, refresh: "1" });
      // A first factor needs a credential at the pod: no Synap Cloud button.
      expect(
        new URL(href, window.location.origin).searchParams.get("credential")
      ).toBe("pod");
    }
    expect(seen.passkeysReturnTo?.startsWith(`${STEP}#`)).toBe(true);
  });

  it("quiet draws no filled primary button; the same cards are filled otherwise", async () => {
    const filled = async (quiet: boolean) => {
      const host = document.createElement("div");
      document.body.appendChild(host);
      root = createRoot(host);
      await act(async () => {
        root!.render(
          createElement(WaysInSection, {
            returnTo: STEP,
            status: { kind: "ready", data: STATUS },
            onCodesChanged: async () => undefined,
            email: "a@b.c",
            quiet,
          })
        );
      });
      await settle();
      const names = ["Add an authenticator app", "Create recovery codes"];
      const out = names.map((n) =>
        buttonNamed(n).className.includes("bg-primary")
      );
      act(() => root?.unmount());
      root = null;
      host.remove();
      return { out, passkeys: seen.passkeysQuiet };
    };
    // Control: on its own page the cards keep their filled primary.
    expect(await filled(false)).toEqual({ out: [true, true], passkeys: false });
    expect(await filled(true)).toEqual({ out: [false, false], passkeys: true });
  });
});
