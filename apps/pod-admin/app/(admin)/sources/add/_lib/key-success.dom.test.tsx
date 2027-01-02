// @vitest-environment jsdom
/**
 * Saving a key ends on the success step (pod document 3cf15254 §6, "Key /
 * vault package"), after the package's declared check runs with the saved
 * key (decision 746c54ba, `capabilities.credentials.check`): "connected" only
 * when the service answered; "{name}'s key is saved" when the package declares
 * no check; while checking, no mark and the primary waits; a failed check has
 * no success mark, says why, and offers "Try another key" (given in place of
 * the saved one) and a quiet re-check; a check REQUEST that failed is not a
 * key that failed. A refused save never shows the step. Every name and id is
 * invented.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  added: [] as Record<string, unknown>[],
  outcome: "ok" as "ok" | "refused",
  keyUse: null as unknown,
  offered: [] as Record<string, unknown>[],
  pushed: [] as string[],
  offersInputs: [] as unknown[],
  // What `capabilities.credentials.check` answers, as the query reads it.
  check: { data: { status: "none" } } as {
    data?: unknown;
    isError?: boolean;
    isFetching?: boolean;
  },
  checkInputs: [] as unknown[],
  checkRefetches: 0,
}));

vi.mock("../../../../../lib/trpc", () => {
  const answer = (data: unknown) => ({
    data,
    error: null,
    isError: false,
    isLoading: false,
    isFetching: false,
    refetch: async () => ({ data, error: null }),
  });
  const reads: Record<string, () => unknown> = {
    "connectors.intakeOffers": () =>
      answer({
        offers: [
          {
            key: "acme-cal",
            name: "Acme Cal",
            state: "installed",
            connect: "vault",
            capabilityId: "cap-1",
          },
        ],
        unavailable: [],
      }),
    "capabilities.registry.sections": () =>
      answer({
        integrations: [
          {
            // The tool's raw name differs from the package's display name:
            // the verbs are matched by the package's id.
            name: "acme_cal",
            containerId: "cap-1",
            verbs: [
              { id: "cal.book", label: "Book a slot", governance: "propose" },
              { id: "cal.list", label: "List bookings", governance: "auto" },
            ],
          },
        ],
      }),
    "connectors.setupOffers": () =>
      answer({
        inPod: { ok: true, offers: h.offered },
        catalog: { ok: true, offers: [] },
      }),
  };
  const node = (path: string): unknown =>
    new Proxy(() => {}, {
      get(_, key) {
        if (typeof key !== "string" || key === "then") return undefined;
        if (key === "useUtils") return () => node("utils");
        if (key === "invalidate") return async () => {};
        if (key === "useQuery")
          return (input?: unknown, opts?: { enabled?: boolean }) => {
            if (path === "connectors.setupOffers" && opts?.enabled !== false)
              h.offersInputs.push(input);
            if (path === "capabilities.credentials.check") {
              h.checkInputs.push(input);
              return {
                data: h.check.data,
                error: h.check.isError ? { message: "boom" } : null,
                isError: !!h.check.isError,
                isLoading: false,
                isFetching: !!h.check.isFetching,
                refetch: async () => {
                  h.checkRefetches += 1;
                  return {};
                },
              };
            }
            return (reads[path] ?? (() => answer([])))();
          };
        if (key === "useMutation")
          return (opts?: {
            onSuccess?: (d: unknown) => void;
            onError?: (e: unknown) => void;
          }) => ({
            isPending: false,
            error: null,
            mutateAsync: async () => ({ results: [] }),
            mutate: (input: Record<string, unknown>) => {
              h.added.push(input);
              if (h.outcome === "refused")
                opts?.onError?.({ data: { code: "INTERNAL_SERVER_ERROR" } });
              else opts?.onSuccess?.({ id: "cred-9", keyUse: h.keyUse });
            },
          });
        return node(path ? `${path}.${key}` : key);
      },
    });
  return { trpc: node("") };
});
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("step=vault&service=acme-cal"),
  usePathname: () => "/sources/add",
  useRouter: () => ({
    push: (to: string) => void h.pushed.push(to),
    replace() {},
    refresh() {},
  }),
}));
vi.mock("../../../components/side-nav-role", () => ({
  useConsoleRole: () => "admin",
}));
vi.mock("../../../../_lib/secret/new-secret-field", () => ({
  NewSecretInput: ({
    label,
    value,
    onValueChange,
  }: {
    label: string;
    value: string;
    onValueChange: (v: string) => void;
  }) => (
    <input
      aria-label={label}
      data-key-input=""
      value={value}
      onChange={(e) => onValueChange(e.target.value)}
    />
  ),
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addListener() {},
  removeListener() {},
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

import { VaultStep } from "./add-source";
import { readFlow } from "./add-source-model";

let root: Root | null = null;
let host: HTMLElement;

function open() {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const flow = readFlow(new URLSearchParams("step=vault&service=acme-cal"), {
    isPodAdmin: true,
  });
  act(() => {
    root!.render(<VaultStep flow={flow} offerKey="acme-cal" />);
  });
}
async function saveKey() {
  const input = host.querySelector<HTMLInputElement>("[data-key-input]")!;
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!;
    set.call(input, "sk-invented");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const connect = [...host.querySelectorAll("button")].find((b) =>
    /Connect$/.test(b.textContent ?? "")
  )!;
  await act(async () => {
    connect.click();
  });
}

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
  h.added = [];
  h.outcome = "ok";
  h.keyUse = null;
  h.offered = [];
  h.pushed = [];
  h.offersInputs = [];
  h.check = { data: { status: "none" } };
  h.checkInputs = [];
  h.checkRefetches = 0;
});

const primary = () =>
  host.querySelector<HTMLButtonElement>("button[data-primary]");
const button = (name: RegExp) =>
  [...host.querySelectorAll("button")].find((b) =>
    name.test(b.textContent ?? "")
  );

describe("a key saved", () => {
  it("with no check declared, ends on the success step: saved (never connected), the package's name, its verbs, nothing to wait for", async () => {
    open();
    await saveKey();
    expect(h.added).toHaveLength(1);
    expect(host.querySelector("[data-success=success]")).not.toBeNull();
    // Saving is proven; connecting is not (no test call runs on save).
    expect(host.textContent).toContain("Acme Cal’s key is saved");
    expect(host.textContent).not.toContain("is connected");
    expect(
      host.querySelector(
        "[role=status].sr-only:not([data-offers-announcement])"
      )?.textContent
    ).toBe("Acme Cal’s key is saved");
    expect(host.querySelector("[data-account-line]")?.textContent).toBe(
      "Acme Cal"
    );
    expect(host.textContent).not.toContain("sk-invented");
    expect(host.textContent).toContain("Book a slot");
    expect(host.textContent).toContain("List bookings");
    expect(host.textContent).toContain("Nothing to wait for");
    // Offers are read by the capability the key was saved against, never by a
    // tool id or a provider name.
    expect(h.offersInputs.at(-1)).toEqual({ capabilityId: "cap-1" });
    // The way on is the source's own page.
    const done = [...host.querySelectorAll("button")].find((b) =>
      /Done/.test(b.textContent ?? "")
    )!;
    act(() => done.click());
    expect(h.pushed).toEqual(["/sources/cred-9"]);
  });

  it("keeps the key-use line inside the success step", async () => {
    h.keyUse = {
      repointed: ["tool-2"],
      proposed: [],
      keptFixedKey: [],
      failed: [],
    };
    open();
    await saveKey();
    expect(host.querySelector("[data-key-use=repointed]")).not.toBeNull();
    expect(host.querySelector("[data-success=success]")).not.toBeNull();
  });

  it("a refused save is not a success", async () => {
    h.outcome = "refused";
    open();
    await saveKey();
    expect(h.added).toHaveLength(1);
    expect(host.querySelector("[data-success]")).toBeNull();
    expect(host.textContent).not.toContain("is connected");
    expect(host.querySelector("[data-key-input]")).not.toBeNull();
  });
});

describe("a saved key's check", () => {
  it("runs with the saved key's credential, and while it runs: no mark, the primary waits", async () => {
    h.check = { isFetching: true };
    open();
    await saveKey();
    expect(h.checkInputs.at(-1)).toEqual({
      capabilityId: "cap-1",
      credentialId: "cred-9",
    });
    expect(host.querySelector("[data-key-check=checking]")).not.toBeNull();
    expect(host.textContent).toContain("Checking the key…");
    expect(host.querySelector("[data-success-mark=arriving]")).not.toBeNull();
    expect(host.querySelector("[data-success-mark=success]")).toBeNull();
    expect(primary()?.disabled).toBe(true);
    expect(host.textContent).not.toContain("is connected");
    expect(host.textContent).not.toContain("key is saved");
  });

  it("answered ok: connected, with the success mark", async () => {
    h.check = { data: { status: "ok" } };
    open();
    await saveKey();
    expect(host.querySelector("[data-success=success]")).not.toBeNull();
    expect(host.querySelector("[data-success-mark=success]")).not.toBeNull();
    expect(host.textContent).toContain("Acme Cal is connected");
    expect(host.textContent).not.toContain("key is saved");
  });

  it("failed: no success mark, why, Try another key gives the key in place of the saved one, Check again re-runs it", async () => {
    h.check = {
      data: {
        status: "failed",
        code: "refused",
        httpStatus: 401,
        reason: "The service refused the key (401).",
      },
    };
    open();
    await saveKey();
    expect(host.querySelector("[data-success]")).toBeNull();
    expect(host.querySelector("[data-success-mark=success]")).toBeNull();
    expect(host.querySelector("[data-success-mark=failed]")).not.toBeNull();
    expect(host.querySelector("[data-key-failed=refused]")?.textContent).toBe(
      "Acme Cal didn’t accept this key. Check that you copied all of it, or try another."
    );
    expect(host.textContent).not.toContain("is connected");
    // The status is behind Details, never in the sentence.
    expect(host.querySelector("[data-key-details]")?.textContent).toContain(
      "Status 401"
    );
    expect(host.querySelector("[data-key-failed]")?.textContent).not.toContain(
      "401"
    );
    expect(primary()?.textContent).toBe("Try another key");

    await act(async () => {
      button(/^Check again$/)!.click();
    });
    expect(h.checkRefetches).toBe(1);

    await act(async () => {
      primary()!.click();
    });
    expect(host.querySelector("[data-key-input]")).not.toBeNull();
    await saveKey();
    // The second key goes to the SAME credential (an update), not a new one.
    expect(h.added).toHaveLength(2);
    expect(h.added[1]).toEqual({
      capabilityId: "cap-1",
      credentialId: "cred-9",
      value: "sk-invented",
    });
  });

  it("a check request that failed is not a failed key: it says the check could not run, with a retry", async () => {
    h.check = { isError: true };
    open();
    await saveKey();
    expect(host.querySelector("[data-key-check=unchecked]")).not.toBeNull();
    expect(host.querySelector("[data-success]")).toBeNull();
    expect(host.querySelector("[data-success-mark=success]")).toBeNull();
    expect(host.querySelector("[data-key-failed]")).toBeNull();
    expect(host.textContent).toContain("The key couldn’t be checked.");
    expect(host.textContent).not.toContain("is connected");
    expect(button(/^Try another key$/)).toBeUndefined();
    // The key is saved: the way on is the source, not "Skip for now".
    expect(primary()?.textContent).toBe("Go to Acme Cal");
    const alert = [...host.querySelectorAll("[role=alert]")].find(
      (n) => n.textContent === "The key couldn’t be checked."
    )!;
    await act(async () => {
      alert.parentElement!.querySelector("button")!.click();
    });
    expect(h.checkRefetches).toBe(1);
  });
});
