// @vitest-environment jsdom
/**
 * The install flow in a real DOM (jsdom), for what a static render cannot
 * show: the browser's own constraint check on the settings form, and the
 * Change settings dialog (a portal, drawn only on the client). tRPC and the
 * presence door are stubs; nothing here reaches a pod.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({ answers: new Map<string, unknown>() }));

vi.mock("../../../lib/trpc", () => {
  const leaf = (path: string): unknown =>
    new Proxy(() => undefined, {
      get(_t, key: string) {
        if (key === "useQuery")
          return () => ({
            data: h.answers.get(path),
            isLoading: false,
            error: null,
            refetch: () => undefined,
          });
        if (key === "useMutation")
          return () => ({ mutateAsync: vi.fn(), isPending: false });
        if (key === "useUtils") return () => leaf("utils");
        return leaf(path ? `${path}.${key}` : key);
      },
    });
  return { trpc: leaf("") };
});
vi.mock("../presence/use-sensitive-actions", () => ({
  useRequestInstallation: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/my-devices/pc-1",
  useRouter: () => ({ push() {}, replace() {} }),
}));

import type { SettingsDeclaration } from "@synap-core/types/capability-manifest";
import { EditSettings } from "./installed-here";
import { InlinePicture } from "../media/media-view";
import type { LocationTarget, ToolPlacement } from "./model";
import { row } from "./test-fixtures";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has neither; the dialog's motion and sizing read them.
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
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

let root: Root | null = null;
function mount(el: ReactElement) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host);
    root.render(el);
  });
}
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  h.answers.clear();
});

/** The person's one computer: 120 GB free where it last checked. */
const STUDIO: LocationTarget = {
  id: "pc-1",
  name: "Studio Mac",
  os: "darwin",
  online: true,
  runnerSeenAt: "2026-12-08T10:00:00.000Z",
  folders: [
    {
      computerId: "pc-1",
      path: "/Users/me/Movies",
      ready: true,
      freeBytes: 120e9,
      totalBytes: 500e9,
      checkedAt: "2026-12-08T09:00:00.000Z",
    },
  ],
};

/** A size bound by the free space, a duration in minutes, a whole number. */
const SIZED: SettingsDeclaration = {
  version: 2,
  fields: [
    {
      key: "keepFree",
      label: "Keep free",
      type: "size",
      unit: "GB",
      min: 0,
      boundBy: "freeSpace",
      default: 5_000_000_000,
    },
    {
      key: "buffer",
      label: "Buffer",
      type: "duration",
      unit: "minutes",
      min: 60,
      max: 7200,
      default: 1800,
    },
    {
      key: "spoolLimitMb",
      label: "Local spool limit (MB)",
      type: "number",
      integer: true,
      min: 500,
      max: 100000,
      default: 5000,
    },
  ],
};

const LOCATED: SettingsDeclaration = {
  version: 2,
  fields: [
    {
      key: "storeOn",
      label: "Store recordings on",
      type: "location",
      engine: { setting: "storage" },
    },
  ],
};

function placement(
  settings: SettingsDeclaration,
  locationTargets: LocationTarget[] | null
): ToolPlacement {
  return {
    capabilityKey: "screen-recorder",
    settings,
    settingsProblem: null,
    consent: null,
    definitionDigest: "a".repeat(64),
    locationTargets,
  } as unknown as ToolPlacement;
}

function editSettings(
  settings: SettingsDeclaration,
  kept: Record<string, unknown>,
  locationTargets: LocationTarget[] | null
) {
  h.answers.set(
    "installations.forCapability",
    placement(settings, locationTargets)
  );
  mount(
    <EditSettings
      row={row({ settings: kept })}
      computer={{ id: "pc-1", name: "Studio Mac" }}
      onClose={() => undefined}
    />
  );
  const form = document.querySelector("form");
  if (!form) throw new Error("Change settings drew no form");
  return form;
}

const inputLabelled = (form: HTMLFormElement, label: string) => {
  const el = Array.from(form.querySelectorAll("label")).find((l) =>
    l.textContent?.startsWith(label)
  );
  const input = el?.htmlFor ? document.getElementById(el.htmlFor) : null;
  if (!(input instanceof HTMLInputElement))
    throw new Error(`no input labelled ${label}`);
  return input;
};

describe("Change settings — the browser never blocks a save on its own check", () => {
  // Rules out: a kept 1.5 GB or 90 s (1.5 min) refused by a native `step`,
  // which blocked every save of the form it sits in.
  it("fractional sizes and durations pass the form's constraint check", () => {
    // No folder checked yet: no slider, only the typed numbers (jsdom does
    // not round a range input's value to its step as a browser does).
    const form = editSettings(
      SIZED,
      { keepFree: 1_500_000_000, buffer: 90, spoolLimitMb: 5000 },
      [{ ...STUDIO, folders: [] }]
    );
    expect(form.querySelector('input[type="range"]')).toBeNull();
    expect(form.noValidate).toBe(true);
    expect(inputLabelled(form, "Keep free").value).toBe("1.5");
    expect(inputLabelled(form, "Buffer").value).toBe("1.5");
    expect(form.checkValidity()).toBe(true);
  });

  // Rules out: a kept size now above the free space refused by a native
  // `max` (or by the "over" warning set as a custom validity): warned in
  // words, never a block.
  it("a kept size above the free space warns and still passes", () => {
    const form = editSettings(
      SIZED,
      { keepFree: 500e9, buffer: 1800, spoolLimitMb: 5000 },
      [STUDIO]
    );
    const keepFree = inputLabelled(form, "Keep free");
    expect(keepFree.value).toBe("500");
    expect(keepFree.hasAttribute("max")).toBe(false);
    expect(document.body.textContent).toContain("More than the 120 GB free");
    expect(keepFree.validationMessage).toBe("");
    expect(form.checkValidity()).toBe(true);
  });
});

describe("Change settings — computers not read are never 'no computer'", () => {
  // Rules out: the call site folding an unread `locationTargets` (null)
  // into an empty list, drawn as "You have no computer connected yet."
  it("locationTargets null says the computers could not be read", () => {
    editSettings(LOCATED, {}, null);
    const page = document.body.textContent ?? "";
    expect(page).toContain("Your computers could not be read here.");
    expect(page).not.toContain("You have no computer connected yet.");
  });

  it("an empty list is an empty answer: it invites the person's computers", () => {
    editSettings(LOCATED, {}, []);
    expect(document.body.textContent).toContain(
      "You have no computer connected yet."
    );
  });
});

describe("InlinePicture — a picture the browser cannot decode", () => {
  // Rules out: a broken-image icon where an app's initial belongs.
  it("falls back to the caller's fallback", () => {
    mount(
      <InlinePicture
        value="data:image/png;base64,AAAA"
        edge={16}
        fallback={<span data-testid="initial">M</span>}
      />
    );
    const img = document.querySelector("img");
    expect(img).not.toBeNull();
    act(() => {
      img!.dispatchEvent(new Event("error"));
    });
    expect(document.querySelector("img")).toBeNull();
    expect(document.querySelector('[data-testid="initial"]')?.textContent).toBe(
      "M"
    );
  });
});
