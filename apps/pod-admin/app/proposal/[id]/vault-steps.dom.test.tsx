// @vitest-environment jsdom
/**
 * A vault import's review MOUNTED and pressed (decision 99b638b1): the three
 * steps one at a time, each with ONE filled button (Next, Next, then the
 * decision bar's Approve on Records); a step done is a door back; a project
 * unticked on Projects is read by its view on Views before the pod answers;
 * Records is the request's own review, without the projects and views it
 * already showed. The server-rendered rows and the model are covered by
 * `vault-steps.test.tsx` and `vault-steps-model.test.ts`.
 */
import { createElement } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../(admin)/components/side-nav-role", () => ({
  useConsoleRole: () => "admin",
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/proposal",
  useRouter: () => ({ replace() {}, push() {} }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: unknown }) =>
    createElement("a", { href }, children as never),
}));
vi.mock("next/dynamic", async () => {
  const { default: MarkdownView } =
    await import("../../_lib/object/content/markdown-view");
  return { default: () => MarkdownView };
});
vi.mock("../../_lib/object/content/rendered-object", () => ({
  RenderedObject: (props: { fallback: unknown }) =>
    createElement("div", null, props.fallback as never),
}));
vi.mock("@heroui/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@heroui/react")>()),
  addToast: () => "",
  closeToast() {},
}));
vi.mock("../../../lib/trpc", async () => ({
  trpc: (await import("./vault-steps-fixture")).vaultTrpcDouble(),
}));

import { ProposalReview } from "./ProposalReview";
import { VAULT_IDS, vaultProposal, vaultState } from "./vault-steps-fixture";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom draws no layout: what HeroUI and react-aria ask of the window.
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
if (!(globalThis as { ResizeObserver?: unknown }).ResizeObserver) {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

let root: Root | null = null;
beforeEach(() => {
  vaultState.calls.length = 0;
  vaultState.proposal = vaultProposal();
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function mount() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <ProposalReview
        proposalId={VAULT_IDS.PROPOSAL}
        identity="Grace"
        details
      />
    )
  );
}

const $ = (selector: string) => document.querySelector<HTMLElement>(selector);
const all = (selector: string) => document.querySelectorAll(selector).length;
const press = (el: HTMLElement | null) => {
  expect(el, "the control is drawn").not.toBeNull();
  act(() => el!.click());
};
const next = () => press($('[data-verb="vault-next"]'));

describe("a vault import's review, one step at a time", () => {
  it("walks Projects → Views → Records, one filled button each", () => {
    mount();
    expect($("[data-vault-steps]")?.dataset.vaultSteps).toBe("projects");
    expect(all("[data-vault-step]")).toBe(1);
    expect(all('[data-verb="vault-next"]')).toBe(1);
    expect(all("[data-decision-verbs]")).toBe(0);

    next();
    expect($("[data-vault-steps]")?.dataset.vaultSteps).toBe("views");
    expect($('[data-vault-step="views"]')).not.toBeNull();
    expect($('[data-vault-step="projects"]')).toBeNull();
    expect(all('[data-verb="vault-next"]')).toBe(1);
    expect(all("[data-decision-verbs]")).toBe(0);

    next();
    expect($("[data-vault-steps]")?.dataset.vaultSteps).toBe("records");
    expect(all("[data-vault-step]")).toBe(0);
    // Records: the decision bar, its Approve the one filled verb.
    expect(all('[data-verb="vault-next"]')).toBe(0);
    expect(all("[data-decision-verbs]")).toBe(1);
    // The request's own records, never its projects and views again.
    expect($('[data-proposed-record="e0"]')).not.toBeNull();
    expect($('[data-proposed-record="e1"]')).not.toBeNull();
    for (const ref of ["p-alpha", "p-beta", "v-alpha", "v-notes"]) {
      expect($(`[data-proposed-record="${ref}"]`)).toBeNull();
    }
  });

  it("a step done is a door back to it", () => {
    mount();
    next();
    next();
    press($('[data-vault-step-door="projects"]'));
    expect($("[data-vault-steps]")?.dataset.vaultSteps).toBe("projects");
    expect($('[data-vault-step="projects"]')).not.toBeNull();
    expect(all("[data-decision-verbs]")).toBe(0);
  });

  it("unticking a project writes rejectItem, and its view shows unticked on Views", () => {
    mount();
    const box = $('[data-vault-item="p-alpha"] input[type="checkbox"]');
    expect((box as HTMLInputElement | null)?.checked).toBe(true);
    press(box);
    expect(vaultState.calls).toEqual([
      {
        door: "rejectItem",
        input: { proposalId: VAULT_IDS.PROPOSAL, itemRef: "p-alpha" },
      },
    ]);
    expect($('[data-vault-item="p-alpha"]')?.dataset.vaultTicked).toBe("off");
    next();
    const view = $('[data-vault-item="v-alpha"]');
    expect(view?.dataset.vaultTicked).toBe("off");
    expect(view?.querySelector("[data-vault-project-left-out]")).not.toBeNull();
    expect(
      (view?.querySelector('input[type="checkbox"]') as HTMLInputElement | null)
        ?.disabled
    ).toBe(true);
    // A view of no project stands on its own.
    expect($('[data-vault-item="v-notes"]')?.dataset.vaultTicked).toBe("on");
  });
});

describe("an import's review: quality line, Approve count, why it changed", () => {
  const withImportData = (dispositions?: Record<string, unknown>) => {
    const p = vaultProposal(dispositions ? { dispositions } : {});
    Object.assign(p.data, {
      quality: {
        score: 82,
        summary: "Quality 82/100 — 1 warning(s); review homes.",
        findings: [
          { id: "hollow", severity: "warn", message: "26 hollow records" },
        ],
      },
      changedBy: {
        e0: [
          { rule: "kind-corrected", why: "Made a Note instead of a Person." },
        ],
      },
    });
    return p;
  };
  const label = () => $("[data-decision-verbs]")?.textContent ?? "";
  const counts = () => {
    const m = /Approve (\d+) of (\d+)/.exec(label());
    expect(m, `Approve says its count: "${label()}"`).not.toBeNull();
    return { ticked: Number(m![1]), total: Number(m![2]) };
  };
  const toRecords = () => {
    next();
    next();
  };

  it("draws the pod's own quality line, its findings behind a disclosure", () => {
    vaultState.proposal = withImportData();
    mount();
    expect($("[data-import-quality]")?.textContent).toContain("Quality 82/100");
    // One rung away: the findings are drawn only once opened.
    expect($("[data-import-findings]")).toBeNull();
    press($("[data-import-quality] button"));
    expect($("[data-import-findings]")?.textContent).toContain(
      "26 hollow records"
    );
  });

  it("Approve counts the items not left out, and follows an untick", () => {
    vaultState.proposal = withImportData({});
    mount();
    toRecords();
    const before = counts();
    expect(before.total).toBeGreaterThan(before.ticked - 1);
    // The pod answers an untick with a disposition; the page reads it again.
    vaultState.proposal = withImportData({ e0: { status: "reject" } });
    act(() =>
      root!.render(
        <ProposalReview
          proposalId={VAULT_IDS.PROPOSAL}
          identity="Grace"
          details
        />
      )
    );
    const after = counts();
    expect(after.total).toBe(before.total);
    expect(after.ticked).toBe(before.ticked - 1);
  });

  it("a card the import changed carries its reason behind one disclosure", () => {
    vaultState.proposal = withImportData();
    mount();
    toRecords();
    const card = $('[data-proposed-record="e0"]');
    const note = card?.querySelector("[data-import-changed-by]");
    expect(note, "the changed card has the disclosure").not.toBeNull();
    expect(note?.textContent).toContain("Why the import changed this");
    expect(note?.textContent).not.toContain("instead of a Person");
    press(note!.querySelector("button") as HTMLElement);
    expect(note?.textContent).toContain("Made a Note instead of a Person.");
    // A card no rule touched has none.
    expect(
      $('[data-proposed-record="e1"]')?.querySelector(
        "[data-import-changed-by]"
      )
    ).toBeNull();
  });
});
