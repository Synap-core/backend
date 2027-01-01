// @vitest-environment jsdom
/**
 * The app setting on a trusted app's page: only the groups the pod can open
 * are drawn, a switch saves at once, opening sends or deletions asks first,
 * a failed save returns the switches to what the pod holds, and an app that
 * is not trusted says so.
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
const FIVE = [...THREE, "sends", "deletions"];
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
  useSetAppDecides: (_o: unknown, defaults: { onError?: () => void }) => {
    h.handlers = defaults;
    return { mutate: h.save, isPending: false };
  },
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
const draw = (
  decides: string[],
  decidableGroups: string[],
  extra: Record<string, unknown> = {}
) => {
  h.policy = {
    decidableGroups,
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
  it("with three groups: only those rows, two choices, the rest in the pod", async () => {
    await draw(THREE, THREE);
    expect(text()).toContain("Fiches et documents");
    expect(text()).toContain("Suivis");
    expect(text()).toContain("Imports");
    expect(text()).not.toContain("Envois");
    expect(text()).not.toContain("Suppressions");
    expect(text()).not.toContain("Presque tout");
    expect(text()).toContain("Rien");
    expect(text()).toContain("Le quotidien");
    expect(text()).toContain("Accès, outils et sécurité");
    expect(text()).toContain("Toujours dans le pod");
    expect(text()).toContain("Le reste s’ouvre dans le pod.");
    // The last row carries no switch.
    expect(switches()).toHaveLength(3);
  });

  it("with five groups: the full screen", async () => {
    await draw(["changes"], FIVE);
    expect(text()).toContain("Presque tout");
    expect(text()).toContain("Envois");
    expect(text()).toContain("Suppressions");
    expect(switches()).toHaveLength(5);
  });

  it("nothing approved says everything opens in the pod", async () => {
    await draw([], THREE);
    expect(text()).toContain("Tout s’ouvre dans le pod.");
  });

  it("a switch among the everyday groups saves at once", async () => {
    await draw(THREE, THREE);
    await act(async () => switchOf("Imports").click());
    expect(h.save).toHaveBeenCalledWith({
      clientId: CLIENT,
      from: THREE,
      decides: ["changes", "followups"],
    });
  });

  it("opening sends asks first and saves only once confirmed", async () => {
    await draw(THREE, FIVE);
    await act(async () => switchOf("Envois").click());
    expect(h.save).not.toHaveBeenCalled();
    expect(text()).toContain("Envoyer depuis Menteo ?");
    expect(text()).toContain("Il ne demandera plus Face ID.");
    expect(text()).toContain("Annuler");
    const confirm = [...document.querySelectorAll("button")].find(
      (b) => b.textContent === "Confirmer avec Face ID"
    )!;
    await act(async () => confirm.click());
    expect(h.save).toHaveBeenCalledWith({
      clientId: CLIENT,
      from: THREE,
      decides: ["changes", "followups", "imports", "sends"],
    });
  });

  it("a failed save reads the pod again, then shows what it holds and says so", async () => {
    await draw(THREE, THREE);
    await act(async () => switchOf("Imports").click());
    expect(switchOf("Imports").checked).toBe(false);
    await act(async () => h.handlers.onError?.());
    expect(h.refetch).toHaveBeenCalled();
    expect(switchOf("Imports").checked).toBe(true);
    expect(text()).toContain("Voici ce que le pod retient maintenant.");
  });

  it("an app that is not trusted says it must be trusted first, with its switch", async () => {
    h.policy = { decidableGroups: THREE, trusted: [] };
    await render();
    expect(text()).toContain("Faites d’abord confiance à Menteo");
    expect(text()).not.toContain("Fiches et documents");
    await act(async () => switches()[0]!.click());
    expect(h.trust).toHaveBeenCalledWith({ clientId: CLIENT });
  });

  it("lapsed trust says so and offers to trust again", async () => {
    await draw([], THREE, { lapsed: true });
    expect(text()).toContain("a changé depuis que vous lui faites confiance");
    expect(text()).toContain("Lui faire de nouveau confiance");
    expect(text()).not.toContain("Fiches et documents");
  });
});
