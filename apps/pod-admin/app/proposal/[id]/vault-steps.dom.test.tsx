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

describe("an import's review: header, Approve count, why it changed", () => {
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

  it("heads the review with what it adds, findings behind a disclosure", () => {
    vaultState.proposal = withImportData({});
    mount();
    const adds = $("[data-import-adds]")?.textContent ?? "";
    expect(adds).toContain("Adds 3 views");
    expect(adds).toContain("2 notes");
    expect(adds).toContain("2 projects");
    // The pod's score and summary sentence are not said.
    expect(document.body.textContent).not.toContain("Quality 82/100");
    expect($("[data-import-quality]")?.textContent).toContain(
      "1 thing to check"
    );
    // One rung away: the findings are drawn only once opened.
    expect($("[data-import-findings]")).toBeNull();
    press($("[data-import-quality] button"));
    expect($("[data-import-findings]")?.textContent).toContain(
      "26 hollow records"
    );
  });

  it("the header's door moves to the records and opens what was left out", () => {
    const p = withImportData();
    Object.assign((p.data as unknown as { quality: object }).quality, {
      foldedRecords: [
        {
          title: "Sourdough rests overnight.",
          file: "Bakery.md",
          reason: "left out: beyond unit 1 context",
          unit: 2,
          text: "Sourdough rests overnight.",
        },
      ],
    });
    vaultState.proposal = p;
    mount();
    expect($("[data-import-left-out]")).toBeNull();
    press($("[data-import-left-out-door]"));
    expect($("[data-vault-steps]")?.dataset.vaultSteps).toBe("records");
    const list = $("[data-import-left-out]");
    expect(list?.textContent).toContain("Sourdough rests overnight.");
    expect(list?.textContent).not.toContain("unit 1");
    // Its title says it all: the row has no disclosure of its own.
    expect(list?.querySelectorAll("li button").length).toBe(0);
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

  /* A left-out passage filed as an item that starts out dropped. */
  const withPassage = (dispositions: Record<string, unknown>) => {
    const p = withImportData(dispositions);
    const data = p.data as unknown as {
      operations: unknown[];
      quality: Record<string, unknown>;
    };
    data.operations.push({
      op: "create_entity",
      ref: "left-1",
      profileSlug: "note",
      title: "PASSAGE-ONE",
    });
    data.quality.foldedRecords = [
      {
        title: "PASSAGE-ONE",
        file: "Bakery.md",
        reason: "left out: a greeting",
        unit: 2,
        ref: "left-1",
      },
    ];
    const graph = p.review.graph as unknown as {
      entities: unknown[];
      relations: unknown[];
    };
    graph.entities.push({
      ref: "left-1",
      profileSlug: "note",
      title: "PASSAGE-ONE",
    });
    graph.relations.push({
      type: "derived_from",
      sourceLabel: "PASSAGE-ONE",
      targetLabel: "NOTE-ONE",
      sourceRef: "left-1",
      targetRef: "e0",
      itemRef: "$rel0",
    });
    return p;
  };
  const dropped = {
    "left-1": { status: "reject", reasonCode: "import-left-out" },
  };

  it("a dropped passage is no record, and Approve's total has it", () => {
    vaultState.proposal = withImportData({});
    mount();
    toRecords();
    const without = counts();
    act(() => root?.unmount());
    document.body.innerHTML = "";

    vaultState.proposal = withPassage(dropped);
    mount();
    toRecords();
    // Neither a card nor a link while the list is closed.
    expect(document.body.textContent).not.toContain("PASSAGE-ONE");
    expect(counts()).toEqual({
      ticked: without.ticked,
      total: without.total + 1,
    });
  });

  it("a passage made a record counts, and is left out from the list only", () => {
    vaultState.proposal = withPassage({});
    mount();
    toRecords();
    expect($('[data-proposed-record="left-1"]')).not.toBeNull();
    expect(counts().ticked).toBe(counts().total);
    expect($('[data-verb="leave-out"][data-item-ref="e0"]')).not.toBeNull();
    expect($('[data-verb="leave-out"][data-item-ref="left-1"]')).toBeNull();
  });

  it("Make a record restores the passage's item; Leave out drops it again", () => {
    vaultState.proposal = withPassage(dropped);
    mount();
    press($("[data-import-left-out-door]"));
    press($('[data-verb="make-record"][data-item-ref="left-1"]'));
    expect(vaultState.calls).toEqual([
      {
        door: "restoreItem",
        input: { proposalId: VAULT_IDS.PROPOSAL, itemRef: "left-1" },
      },
    ]);
    expect($("[data-left-out-taken]")?.textContent).toContain("Will be added");
    press($('[data-import-left-out] [data-verb="leave-out"]'));
    expect(vaultState.calls[1]).toEqual({
      door: "rejectItem",
      input: {
        proposalId: VAULT_IDS.PROPOSAL,
        itemRef: "left-1",
        reasonCode: "import-left-out",
      },
    });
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
