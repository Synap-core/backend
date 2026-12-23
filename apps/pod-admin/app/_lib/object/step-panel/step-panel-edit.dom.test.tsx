// @vitest-environment jsdom
/**
 * Editing a process step in the panel, end to end on the host (the mockup's
 * states 2 to 4), through the page's own hook and a faked `playbooks.update`:
 * who is offered "Edit step", what a save sends (the WHOLE stored list, one
 * stage changed, under the version read), and each way a save ends: applied,
 * sent for review, refused for a conflict, refused for the reader, failed.
 * Whatever does not land keeps what the person typed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ProcessRead, ProcessStep } from "@synap-core/types/processes";

const STORED = [
  { key: "read-marks", name: "Read the marks", category: "started" },
  {
    key: "file-pack",
    name: "File one pack",
    category: "started",
    goal: "One call with every justified item.",
    tools: ["update_run"],
    expectedOutputs: [{ kind: "proposal", label: "Cleanup pack" }],
  },
];

const h = vi.hoisted(() => ({
  get: undefined as unknown,
  update: null as unknown as ReturnType<typeof import("vitest").vi.fn>,
  invalidated: [] as string[],
  toasts: [] as string[],
}));

vi.mock("@heroui/react", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  addToast: (toast: { title: string }) => h.toasts.push(toast.title),
}));
vi.mock("../use-reauth", () => ({ useReauthOnUnauthorized: () => undefined }));
vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      playbooks: {
        invalidate: async () => void h.invalidated.push("playbooks"),
      },
      proposals: {
        invalidate: async () => void h.invalidated.push("proposals"),
      },
    }),
    playbooks: {
      get: {
        useQuery: () => ({ data: h.get, isError: false }),
      },
      update: {
        useMutation: () => ({
          mutateAsync: (input: unknown) => h.update(input),
          isPending: false,
          error: null,
        }),
      },
    },
  },
}));
vi.mock("../../../../lib/i18n/locale-provider", async () => {
  const { createT } = await import("@synap-core/types/i18n");
  return {
    useConsoleLocale: () => "en",
    useT: (catalogs: Parameters<typeof createT>[1]) => createT("en", catalogs),
  };
});
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(""),
}));

import { useProcessStepPanel } from "./step-panel";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const step = (key: string, over: Partial<ProcessStep> = {}): ProcessStep => ({
  key,
  name: key,
  goal: null,
  category: "work",
  runner: null,
  runnerKind: "ai",
  tools: [],
  requires: [],
  gate: null,
  subjectStatus: null,
  onApproved: null,
  ...over,
});
const READ: Pick<ProcessRead, "steps" | "moves"> = {
  steps: [
    step("read-marks", { name: "Read the marks" }),
    step("file-pack", {
      name: "File one pack",
      goal: "One call with every justified item.",
    }),
  ],
  moves: null,
};

function Page({
  mayEdit,
  read = READ,
}: {
  mayEdit: boolean;
  read?: Pick<ProcessRead, "steps" | "moves">;
}): ReactNode {
  return (
    <div data-panel="">
      {useProcessStepPanel(
        "pb-1",
        read,
        { type: "step", id: "file-pack" },
        () => {},
        mayEdit
      )}
    </div>
  );
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  h.get = { stages: STORED, version: 7 };
  h.update = vi.fn(async () => ({ status: "updated", playbook: {} }));
  h.invalidated = [];
  h.toasts = [];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const mount = (mayEdit = true, read = READ) =>
  act(() => root.render(<Page mayEdit={mayEdit} read={read} />));
const button = (name: string) =>
  [...host.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === name
  ) ?? null;
const press = async (name: string) => {
  await act(async () => {
    button(name)!.click();
  });
};
const nameField = () => host.querySelector<HTMLInputElement>("form input")!;
const goalField = () =>
  host.querySelector<HTMLTextAreaElement>("form textarea")!;
function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const page = () => host.textContent ?? "";

describe("who is offered Edit step", () => {
  it("a reader the door would let write, once what a save stands on is read", () => {
    mount(true);
    expect(button("Edit step")).not.toBeNull();
  });

  it("nobody else: a reader who may not write, or a read still out", () => {
    mount(false);
    expect(button("Edit step")).toBeNull();
    expect(page()).toContain("One call with every justified item.");
    h.get = undefined;
    mount(true);
    expect(button("Edit step")).toBeNull();
  });
});

describe("saving a step's name and instruction", () => {
  it("opens on the step's own words; Save waits for a change", async () => {
    mount();
    await press("Edit step");
    expect(nameField().value).toBe("File one pack");
    expect(goalField().value).toBe("One call with every justified item.");
    expect(button("Edit step")).toBeNull();
    expect(button("Save")!.disabled).toBe(true);
    type(nameField(), "File the pack");
    expect(button("Save")!.disabled).toBe(false);
  });

  it("sends the whole stored list with this stage changed, under the version read; applied closes the form", async () => {
    mount();
    await press("Edit step");
    type(nameField(), "File the pack");
    type(goalField(), "One call. Never twice.");
    await press("Save");
    expect(h.update).toHaveBeenCalledTimes(1);
    expect(h.update.mock.calls[0]![0]).toEqual({
      id: "pb-1",
      expectedVersion: 7,
      stages: [
        STORED[0],
        { ...STORED[1], name: "File the pack", goal: "One call. Never twice." },
      ],
    });
    expect(host.querySelector("form")).toBeNull();
    expect(h.invalidated).toContain("playbooks");
    expect(h.toasts).toEqual(["Saved"]);
    expect(host.querySelector("[data-step-waiting]")).toBeNull();
  });

  it("Cancel drops the form and sends nothing", async () => {
    mount();
    await press("Edit step");
    type(nameField(), "Something else");
    await press("Cancel");
    expect(host.querySelector("form")).toBeNull();
    expect(h.update).not.toHaveBeenCalled();
    expect(page()).toContain("File one pack");
  });

  it("sent for review is a success: the step says its change waits, with the door to the request, and offers no second edit", async () => {
    h.update = vi.fn(async () => ({
      status: "proposed",
      proposalId: "prop 1",
      playbook: null,
    }));
    mount();
    await press("Edit step");
    type(goalField(), "One call. Never twice.");
    await press("Save");
    expect(host.querySelector("form")).toBeNull();
    const waiting = host.querySelector("[data-step-waiting]")!;
    expect(waiting.textContent).toContain("Change waiting for approval");
    expect(waiting.textContent).toContain(
      "Runs still follow the current instruction"
    );
    expect(waiting.querySelector("a")!.getAttribute("href")).toBe(
      "/proposal/prop%201"
    );
    expect(button("Edit step")).toBeNull();
    // The proposed words are shown, the current ones stay one rung away.
    expect(page()).toContain("One call. Never twice.");
    expect(host.querySelector("details")!.textContent).toContain(
      "One call with every justified item."
    );
    expect(h.toasts).toEqual([]);
    expect(h.invalidated).toEqual(["proposals"]);
  });

  it("once the process holds the proposed words, the step reads as itself again", async () => {
    h.update = vi.fn(async () => ({
      status: "proposed",
      proposalId: "prop-1",
      playbook: null,
    }));
    mount();
    await press("Edit step");
    type(goalField(), "One call. Never twice.");
    await press("Save");
    expect(host.querySelector("[data-step-waiting]")).not.toBeNull();
    mount(true, {
      ...READ,
      steps: [
        READ.steps[0]!,
        { ...READ.steps[1]!, goal: "One call. Never twice." },
      ],
    });
    expect(host.querySelector("[data-step-waiting]")).toBeNull();
    expect(button("Edit step")).not.toBeNull();
  });

  const refusal = (code: string, message = "refused") =>
    Object.assign(new Error(message), { data: { code } });

  it.each([
    ["CONFLICT", "conflict", "changed since you opened this step"],
    ["FORBIDDEN", "refused", "You can’t change this playbook"],
    ["BAD_REQUEST", "failed", "couldn’t be saved"],
  ])(
    "a %s is said plainly and keeps what was typed",
    async (code, state, words) => {
      h.update = vi.fn(async () => {
        throw refusal(code);
      });
      mount();
      await press("Edit step");
      type(nameField(), "My new name");
      type(goalField(), "My new words.");
      await press("Save");
      const alert = host.querySelector('[role="alert"]')!;
      expect(alert.getAttribute("data-step-save")).toBe(state);
      expect(alert.textContent).toContain(words);
      expect(nameField().value).toBe("My new name");
      expect(goalField().value).toBe("My new words.");
      expect(host.querySelector("[data-step-waiting]")).toBeNull();
      expect(h.toasts).toEqual([]);
      // Only a conflict offers to read the process again.
      expect(button("Read it again") !== null).toBe(code === "CONFLICT");
    }
  );

  it("after a conflict, reading again and saving sends the NEW list and version, the typed words kept", async () => {
    h.update = vi.fn(async () => {
      throw refusal("CONFLICT");
    });
    mount();
    await press("Edit step");
    type(goalField(), "My new words.");
    await press("Save");
    // Somebody else added a stage: the next read is version 8.
    const NEWER = [
      ...STORED,
      { key: "report", name: "Report", category: "started" },
    ];
    h.get = { stages: NEWER, version: 8 };
    h.update = vi.fn(async () => ({ status: "updated", playbook: {} }));
    await press("Read it again");
    expect(h.invalidated).toContain("playbooks");
    mount();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(goalField().value).toBe("My new words.");
    await press("Save");
    expect(h.update.mock.calls[0]![0]).toEqual({
      id: "pb-1",
      expectedVersion: 8,
      stages: [NEWER[0], { ...NEWER[1], goal: "My new words." }, NEWER[2]],
    });
  });

  it("holds one filled control per state and stays within the budget", async () => {
    mount();
    const controls = () =>
      host.querySelectorAll("button, a, input, textarea, summary").length;
    const filled = () =>
      [...host.querySelectorAll("button")].filter((b) =>
        /bg-primary/.test(b.className)
      ).length;
    expect([filled(), controls()]).toEqual([1, 2]);
    await press("Edit step");
    type(nameField(), "x");
    expect(filled()).toBe(1);
    expect(controls()).toBeLessThanOrEqual(5);
  });
});
