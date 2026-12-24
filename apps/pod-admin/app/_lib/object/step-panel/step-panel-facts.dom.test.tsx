// @vitest-environment jsdom
/**
 * "Show all" on a long field of an automation step, clicked: the whole text
 * comes in place, and "Show less" cuts it again. And the keyboard goes back
 * to the flow's frame when the panel closes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("../../../../lib/trpc", () => ({ trpc: {} }));
vi.mock("../../../../lib/i18n/locale-provider", async () => {
  const { createT } = await import("@synap-core/types/i18n");
  return {
    useConsoleLocale: () => "en",
    useT: (catalogs: Parameters<typeof createT>[1]) => createT("en", catalogs),
  };
});

import { AutomationStepPanel, StepPanelShell } from "./step-panel";
import { automationStepDetail } from "./step-panel-model";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const LONG = "word ".repeat(200).trim();

describe("a long field of an automation step", () => {
  it("is cut, shown whole by Show all in place, and cut again by Show less", () => {
    act(() =>
      root.render(
        <AutomationStepPanel
          onClose={() => {}}
          detail={{
            id: "n",
            title: "Ask",
            kind: "Command",
            index: 1,
            total: 1,
            looksAt: null,
            branches: [],
            facts: [
              {
                field: "prompt",
                value: { kind: "text", text: LONG, mono: false },
              },
            ],
          }}
        />
      )
    );
    const field = () => host.querySelector('[data-step-field="prompt"]')!;
    const toggle = () =>
      [...field().querySelectorAll("button")].find((b) =>
        /Show (all|less)/.test(b.textContent ?? "")
      )!;
    expect(field().textContent).not.toContain(LONG);
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    act(() => toggle().click());
    expect(field().textContent).toContain(LONG);
    expect(toggle().textContent).toBe("Show less");
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    act(() => toggle().click());
    expect(field().textContent).not.toContain(LONG);
  });
});

describe("Show all on a field that holds a secret", () => {
  it("uncovers the masked text only: the secret is nowhere in the page", () => {
    const SECRET =
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlLXBhcnQ";
    const detail = automationStepDetail(
      {
        nodes: [
          {
            id: "n",
            type: "command",
            data: {
              promptOverride: `${LONG} Authorization: Bearer ${SECRET} the-tail-words`,
            },
          },
        ],
      },
      { type: "step", id: "n" }
    )!;
    act(() =>
      root.render(<AutomationStepPanel onClose={() => {}} detail={detail} />)
    );
    const field = () => host.querySelector('[data-step-field="prompt"]')!;
    const toggle = [...field().querySelectorAll("button")].find((b) =>
      /Show all/.test(b.textContent ?? "")
    )!;
    expect(field().textContent).not.toContain("the-tail-words");
    act(() => toggle.click());
    // The whole text is in place, and what it uncovers is the masked text.
    expect(field().textContent).toContain("the-tail-words");
    expect(host.innerHTML).not.toContain(SECRET);
    expect(host.innerHTML).not.toContain("eyJhbGci");
  });
});

describe("closing the panel", () => {
  const page = (panel: boolean) => (
    <StepPanelShell panel={panel ? <button>in the panel</button> : null}>
      <iframe title="the flow" tabIndex={0} />
    </StepPanelShell>
  );

  it("hands the keyboard back to the flow's frame", () => {
    act(() => root.render(page(true)));
    host.querySelector("button")!.focus();
    expect(document.activeElement?.tagName).toBe("BUTTON");
    act(() => root.render(page(false)));
    expect(document.activeElement?.tagName).toBe("IFRAME");
  });

  it("takes no focus on a page that never opened a panel", () => {
    act(() => root.render(page(false)));
    expect(document.activeElement?.tagName).not.toBe("IFRAME");
  });
});
