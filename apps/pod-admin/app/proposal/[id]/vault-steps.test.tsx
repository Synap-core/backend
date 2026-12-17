/**
 * A vault import's review in the order of the act (decision 99b638b1),
 * RENDERED (react-dom/server) through the real page from the wire shape
 * `proposals.get` returns, its presses recorded and driven:
 *
 *   steps     a proposal carrying projects and views opens on Projects: ONE
 *             filled button (Next), no decision bar, no records; a proposal
 *             with no structure, or one decided, is reviewed as before;
 *   projects  a tick list: the signal in words, the notes, the folder, a
 *             door to the project it reuses; unticking calls `rejectItem` on
 *             it, ticking a project filed off calls `restoreItem`;
 *   views     what each lists (a kind's plural, a folder, a project), its
 *             records; the view of an unticked project unticked and
 *             disabled with one line why; what was held back, one line.
 *
 * The moves between steps (Next, the indicator's doors) and a press read on
 * the next step are mounted in `vault-steps.dom.test.tsx`; the model in
 * `vault-steps-model.test.ts`.
 */
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("../../(admin)/components/side-nav-role", () => ({
  useConsoleRole: () => "admin",
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/proposal",
  useRouter: () => ({ replace() {}, push() {} }),
  useSearchParams: () => new URLSearchParams(),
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

const { presses, ticks } = vi.hoisted(() => ({
  /** Button presses, by `data-verb` or their text. */
  presses: new Map<string, () => void>(),
  /** Each checkbox's `onValueChange`, by its item ref. */
  ticks: new Map<string, (on: boolean) => void>(),
}));

vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Button = (props: Record<string, unknown>) => {
    const verb = props["data-verb"] as string | undefined;
    const key =
      verb ?? (typeof props.children === "string" ? props.children : undefined);
    if (key && typeof props.onPress === "function") {
      presses.set(key, props.onPress as () => void);
    }
    return createElement(real.Button, props as never);
  };
  const Checkbox = (props: Record<string, unknown>) => {
    const ref = props["data-item-ref"] as string | undefined;
    if (ref && typeof props.onValueChange === "function") {
      ticks.set(ref, props.onValueChange as (on: boolean) => void);
    }
    return createElement(real.Checkbox, props as never);
  };
  return { ...real, Button, Checkbox, addToast: () => "", closeToast() {} };
});

vi.mock("../../../lib/trpc", async () => ({
  trpc: (await import("./vault-steps-fixture")).vaultTrpcDouble(),
}));

import { ProposalReview } from "./ProposalReview";
import { VaultStepBody } from "./VaultSteps";
import {
  VAULT_IDS,
  vaultProposal,
  vaultState,
  vaultStructure,
} from "./vault-steps-fixture";
import { readVaultStructure } from "@synap-core/types/imports";

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

const count = (html: string, needle: string) => html.split(needle).length - 1;

/** The step indicator. */
const navOf = (html: string) => {
  const at = html.indexOf("data-vault-steps=");
  expect(at, "the step indicator is drawn").toBeGreaterThan(-1);
  return html.slice(at, html.indexOf("</nav>", at));
};

const page = () =>
  renderToStaticMarkup(
    <ProposalReview proposalId={VAULT_IDS.PROPOSAL} identity="Grace" details />
  );

/** One item's row, from its mark to the end of its list item. */
const rowOf = (html: string, ref: string) => {
  const at = html.indexOf(`data-vault-item="${ref}"`);
  expect(at, `the row ${ref} is drawn`).toBeGreaterThan(-1);
  return html.slice(at, html.indexOf("</li>", at));
};

beforeEach(() => {
  presses.clear();
  ticks.clear();
  vaultState.calls.length = 0;
});

describe("a vault import waiting: Projects first, one step at a time", () => {
  it("opens on Projects with ONE filled button, Next, and no decision bar", () => {
    vaultState.proposal = vaultProposal();
    const html = page();
    expect(html).toContain('data-vault-steps="projects"');
    expect(html).toContain('data-vault-step="projects"');
    // A step not reached is not drawn: no views, no records.
    expect(html).not.toContain('data-vault-step="views"');
    expect(html).not.toContain('data-proposed-record="e0"');
    // The one filled button is Next; the decision bar waits for Records.
    expect(count(html, 'data-verb="vault-next"')).toBe(1);
    expect(html).not.toContain("data-decision-verbs");
    expect(presses.has("vault-next")).toBe(true);
    // The indicator names the three steps, the first current.
    const nav = navOf(html);
    expect(text(nav)).toMatch(/Projects.*Views.*Records/);
    expect(nav).toContain('aria-current="step"');
  });

  it("draws each project with its signal, notes, folder and its reuse door", () => {
    vaultState.proposal = vaultProposal();
    const html = page();
    const alpha = rowOf(html, "p-alpha");
    expect(text(alpha)).toContain("Alpha");
    expect(text(alpha)).toContain("Its note says it is a project");
    expect(text(alpha)).toContain("12 notes");
    expect(text(alpha)).toContain("Projects/Alpha");
    expect(text(alpha)).toContain("Reuses the project Alpha");
    expect(alpha).toMatch(
      new RegExp(`href="[^"]*${VAULT_IDS.EXISTING_PROJECT}`)
    );
    expect(alpha).toContain('data-vault-ticked="on"');
    const beta = rowOf(html, "p-beta");
    expect(text(beta)).toContain("Only its folder");
    // Filed off by the importer (`not_confirmed`): unticked.
    expect(beta).toContain('data-vault-ticked="off"');
    expect(beta).not.toContain("data-vault-reuses");
  });

  it("unticking a project calls rejectItem on it; ticking one filed off, restoreItem", () => {
    vaultState.proposal = vaultProposal();
    page();
    ticks.get("p-alpha")!(false);
    ticks.get("p-beta")!(true);
    expect(vaultState.calls).toEqual([
      {
        door: "rejectItem",
        input: { proposalId: VAULT_IDS.PROPOSAL, itemRef: "p-alpha" },
      },
      {
        door: "restoreItem",
        input: { proposalId: VAULT_IDS.PROPOSAL, itemRef: "p-beta" },
      },
    ]);
  });
});

describe("the Views step", () => {
  const views = (dispositions: Record<string, unknown>) =>
    renderToStaticMarkup(
      <VaultStepBody
        proposalId={VAULT_IDS.PROPOSAL}
        step="views"
        structure={readVaultStructure({ vaultStructure: vaultStructure() })!}
        dispositions={dispositions}
      />
    );

  it("says what each view lists and how many records", () => {
    const html = views({});
    expect(text(rowOf(html, "v-notes"))).toContain("Lists Notes");
    expect(text(rowOf(html, "v-notes"))).toContain("40 records");
    expect(text(rowOf(html, "v-notes"))).toContain("List");
    expect(text(rowOf(html, "v-journal"))).toContain(
      "Lists the folder Journal"
    );
    expect(text(rowOf(html, "v-alpha"))).toContain("Lists the project Alpha");
    expect(rowOf(html, "v-alpha")).toContain('data-vault-ticked="on"');
    expect(html).not.toContain("data-vault-project-left-out");
  });

  it("the view of an unticked project is unticked, cannot be ticked alone, and says why", () => {
    const html = views({ "p-alpha": { status: "reject" } });
    const alpha = rowOf(html, "v-alpha");
    expect(alpha).toContain('data-vault-ticked="off"');
    expect(alpha).toContain("data-vault-project-left-out");
    expect(text(alpha)).toContain("Its project is left out.");
    expect(alpha).toMatch(/disabled/);
    // The others stand on their own.
    expect(rowOf(html, "v-notes")).toContain('data-vault-ticked="on"');
  });

  it("says what was held back, once", () => {
    const html = views({});
    expect(count(html, "data-vault-withheld")).toBe(1);
    expect(text(html)).toContain("WITHHELD-VIEWS-REASON");
  });

  it("unticking a view calls rejectItem on the view", () => {
    views({});
    ticks.get("v-notes")!(false);
    expect(vaultState.calls).toEqual([
      {
        door: "rejectItem",
        input: { proposalId: VAULT_IDS.PROPOSAL, itemRef: "v-notes" },
      },
    ]);
  });
});

describe("reviewed as before", () => {
  it("a proposal with no vault structure has no steps, the bar and its records", () => {
    vaultState.proposal = vaultProposal({ structure: null });
    const html = page();
    expect(html).not.toContain("data-vault-steps");
    expect(html).not.toContain('data-verb="vault-next"');
    expect(html).toContain("data-decision-verbs");
    expect(html).toContain('data-proposed-record="e0"');
  });

  it("a structure with nothing to tick and nothing held back has no steps", () => {
    vaultState.proposal = vaultProposal({
      structure: { projects: [], views: [] },
    });
    const html = page();
    expect(html).not.toContain("data-vault-steps");
    expect(html).toContain("data-decision-verbs");
  });

  it("a step with nothing is omitted: no projects, Views first", () => {
    vaultState.proposal = vaultProposal({
      structure: vaultStructure({ projects: [] }),
    });
    const html = page();
    expect(html).toContain('data-vault-steps="views"');
    expect(html).not.toContain('data-vault-step="projects"');
    const nav = navOf(html);
    expect(text(nav)).not.toContain("Projects");
  });

  it("decided, it is the request as before: no steps", () => {
    vaultState.proposal = vaultProposal({ status: "rejected" });
    const html = page();
    expect(html).not.toContain("data-vault-steps");
    expect(html).not.toContain('data-verb="vault-next"');
  });
});
