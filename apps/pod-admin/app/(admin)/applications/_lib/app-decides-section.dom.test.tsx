// @vitest-environment jsdom
/**
 * The app setting on a trusted app's page: the three groups are drawn, a
 * switch saves at once, a failed save returns the switches to what the pod
 * holds, and an app that is not trusted says so.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const CLIENT = "https://menteo.example/client.json";
const THREE = ["changes", "followups", "imports"];
const h = vi.hoisted(() => ({
  policy: {} as Record<string, unknown>,
  save: vi.fn(),
  refetch: vi.fn(async () => undefined),
  trust: vi.fn(),
  handlers: {} as { onError?: () => void },
}));

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ apps: { adminPolicy: { setData: vi.fn() } } }),
    apps: {
      adminSetAppDecides: {
        useMutation: (defaults: { onError?: () => void }) => {
          h.handlers = defaults;
          return { mutate: h.save, isPending: false };
        },
      },
      adminPolicy: {
        useQuery: () => ({
          data: h.policy,
          isLoading: false,
          error: null,
          isFetching: false,
          refetch: h.refetch,
        }),
      },
    },
  },
}));
vi.mock("../../../_lib/presence/use-request-doors", () => ({
  useTrustPodApp: () => ({ mutate: h.trust, isPending: false }),
}));

import { AppDecidesSection } from "./app-decides-section";

let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => {
  setAmbientCatalogLocale("fr");
  h.save.mockReset();
  h.trust.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root?.unmount());
  host.remove();
  document.body.innerHTML = "";
  setAmbientCatalogLocale("en");
});

const render = () =>
  act(async () =>
    root!.render(<AppDecidesSection clientId={CLIENT} appName="Menteo" />)
  );
const draw = (decides: string[], extra: Record<string, unknown> = {}) => {
  h.policy = {
    trusted: [
      {
        clientId: CLIENT,
        documentSha256: "doc-1",
        lapsed: false,
        decides,
        ...extra,
      },
    ],
  };
  return render();
};
const text = () => document.body.textContent ?? "";
const switches = () =>
  document.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
const switchOf = (label: string) =>
  [...switches()].find(
    (i) =>
      document.getElementById(i.getAttribute("aria-labelledby") ?? "")
        ?.textContent === label
  )!;

describe("the app setting", () => {
  it("the three rows, two choices, the rest in the pod", async () => {
    await draw(THREE);
    expect(text()).toContain("Fiches et documents");
    expect(text()).toContain("Suivis");
    expect(text()).toContain("Imports");
    expect(text()).toContain("Rien");
    expect(text()).toContain("Le quotidien");
    expect(text()).toContain("Envois, suppressions, accès");
    expect(text()).toContain("Toujours dans le pod");
    expect(text()).toContain("Le reste s’ouvre dans le pod.");
    // The last row carries no switch.
    expect(switches()).toHaveLength(3);
  });

  it("nothing approved says everything opens in the pod", async () => {
    await draw([]);
    expect(text()).toContain("Tout s’ouvre dans le pod.");
  });

  it("a switch saves at once", async () => {
    await draw(THREE);
    await act(async () => switchOf("Imports").click());
    expect(h.save).toHaveBeenCalledWith({
      clientId: CLIENT,
      from: THREE,
      decides: ["changes", "followups"],
    });
  });

  it("a failed save reads the pod again, then shows what it holds and says so", async () => {
    await draw(THREE);
    await act(async () => switchOf("Imports").click());
    expect(switchOf("Imports").checked).toBe(false);
    await act(async () => h.handlers.onError?.());
    expect(h.refetch).toHaveBeenCalled();
    expect(switchOf("Imports").checked).toBe(true);
    expect(text()).toContain("Voici ce que le pod retient maintenant.");
  });

  it("an app that is not trusted says it must be trusted first, with its switch", async () => {
    h.policy = { trusted: [] };
    await render();
    expect(text()).toContain("Faites d’abord confiance à Menteo");
    expect(text()).not.toContain("Fiches et documents");
    await act(async () => switches()[0]!.click());
    expect(h.trust).toHaveBeenCalledWith({ clientId: CLIENT });
  });

  it("lapsed trust says so and offers to trust again", async () => {
    await draw([], { lapsed: true });
    expect(text()).toContain("a changé depuis que vous lui faites confiance");
    expect(text()).toContain("Lui faire de nouveau confiance");
    expect(text()).not.toContain("Fiches et documents");
  });
});
