// @vitest-environment jsdom
/**
 * A NEW secret typed on the web (P2 slice 5), mounted and pressed: Save is
 * off until a name and a value are typed, then it sends exactly one
 * `secretsVault.create` (the human-only vault door) with the value as typed,
 * and hands the host the new secret's `vault://` ref. The value field is
 * masked and never autofilled from a saved login.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  calls: [] as unknown[],
}));

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ secretsVault: { invalidate: async () => {} } }),
    secretsVault: {
      create: {
        useMutation: (opts: {
          onSuccess: (made: {
            id: string;
            name: string;
            vaultRef: string;
          }) => void;
        }) => ({
          isPending: false,
          mutate: (input: { name: string }) => {
            h.calls.push(input);
            opts.onSuccess({
              id: "s1",
              name: input.name,
              vaultRef: "vault://s1",
            });
          },
        }),
      },
    },
  },
}));

import { NewSecretForm, newSecretCall } from "./new-secret-field";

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

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  h.calls.length = 0;
});

function type(el: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  )!.set!;
  act(() => {
    set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("newSecretCall", () => {
  it("needs a name and a value; trims the name, never the value", () => {
    expect(newSecretCall("", "x")).toBeNull();
    expect(newSecretCall("  ", "x")).toBeNull();
    expect(newSecretCall("GH", "")).toBeNull();
    expect(newSecretCall(" GH ", " v ")).toEqual({
      name: "GH",
      type: "api_key",
      value: " v ",
    });
  });
});

describe("NewSecretForm", () => {
  it("saves through secretsVault.create and hands back the vault ref", () => {
    const created: unknown[] = [];
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() =>
      root!.render(
        <NewSecretForm
          initialName="GITHUB_TOKEN"
          onCreated={(s) => created.push(s)}
        />
      )
    );
    const value = document.querySelector<HTMLInputElement>(
      'input[type="password"]'
    );
    expect(value, "a masked field").not.toBeNull();
    expect(value!.getAttribute("autocomplete")).toBe("new-password");
    const save = document.querySelector<HTMLButtonElement>(
      "[data-new-secret-save]"
    );
    expect(save!.disabled, "Save waits for a value").toBe(true);

    type(value!, "ghp_secret");
    expect(save!.disabled).toBe(false);
    act(() => save!.click());

    expect(h.calls).toEqual([
      { name: "GITHUB_TOKEN", type: "api_key", value: "ghp_secret" },
    ]);
    expect(created).toEqual([
      { id: "s1", name: "GITHUB_TOKEN", vaultRef: "vault://s1" },
    ]);
  });
});
